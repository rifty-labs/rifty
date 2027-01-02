/**
 * Polling-based `fs.watch` and `fs.watchFile`.
 *
 * Browsers have no native filesystem event source for our in-memory / OPFS
 * mirror, so we sample the sync-mirror state on a timer and synthesise `change`
 * / `rename` events that match Node's semantics. A process's `fs.watch` watchers
 * share one poll per interval ({@link WatchPoll}).
 *
 * Default poll interval (Node uses 5007 ms for `watchFile`) is overrideable
 * via options so dev-server use cases can choose tighter loops.
 */

import { NotImplementedError, deferTick, retireEventEmitterListeners } from '@riftydev/io';
import {
  asyncContext,
  clearInterval,
  runInFrame,
  setInterval,
  setTimeout,
} from '@riftydev/io/internal';
import { basename, joinPath, writeCount } from '@riftydev/vfs/internal';
import { name } from '../internal/event-loop-keepalive.ts';
import { noCoiOwnerUnanswered } from '../ipc/owner-unanswered.ts';
import { Buffer } from './buffer.ts';
import { EventEmitter } from './events.ts';
import { validateBoolean } from './fs-arguments.ts';
import { toNodeFsError } from './fs-errors.ts';
import { followedPath, pathToString } from './fs-path.ts';
import { type BigIntStats, Stats, shapeStats } from './fs-stats.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { resolve } from './path.ts';
import { type SameRealmCallbacks, sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { pollCallbackQueue } from './timers-poll.ts';
import { nameTimer, onTimerScopeDispose, timerOwner } from './timers.ts';

export interface WatchOptions {
  /** poll interval in ms (default 250) */
  interval?: number;
  /**
   * Watch the full subtree; events carry the path RELATIVE to the watch root
   * (`src/components/Button.tsx`). Default false — Node parity.
   */
  recursive?: boolean;
  /** `false` unrefs the poll timer so an active watcher doesn't hold the realm alive. */
  persistent?: boolean;
  /** Only 'utf8' (default) — 'buffer' filenames are a loud gap. */
  encoding?: string;
  /** abort signal */
  signal?: AbortSignal;
  /** Falsy: a missing target is a watcher that never reports, not ENOENT; with `recursive` the other way round, as Node. */
  throwIfNoEntry?: boolean;
}

type WatchEvent = 'rename' | 'change';
type WatchListener = (event: WatchEvent, filename: string | null) => void;

function receivedType(value: unknown): string {
  return value === null ? 'null' : typeof value;
}

function invalidOptions(value: unknown): TypeError {
  return Object.assign(
    new TypeError(
      `The "options" argument must be of type string or object. Received ${receivedType(value)}`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

function invalidListener(value: unknown): TypeError {
  return Object.assign(
    new TypeError(
      `The "listener" argument must be of type function. Received ${receivedType(value)}`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

function invalidInterval(value: unknown): TypeError {
  return Object.assign(
    new TypeError(
      `The "interval" argument must be of type number. Received ${receivedType(value)}`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

function intervalOutOfRange(value: number, must: string): RangeError {
  return Object.assign(
    new RangeError(
      `The value of "interval" is out of range. It must be ${must}. Received ${value}`,
    ),
    { code: 'ERR_OUT_OF_RANGE' },
  );
}

/**
 * Node's uint32 interval rule (probed v24): non-number → ERR_INVALID_ARG_TYPE;
 * NaN/fractional/Infinity → ERR_OUT_OF_RANGE "must be an integer"; negative or
 * > uint32-max → the range message; 0 is VALID. The old typeof-only check let
 * setInterval silently coerce NaN/-1/Infinity. Parity: fs/watchfile-overloads.
 */
function assertInterval(value: unknown): asserts value is number | undefined {
  if (value === undefined) return;
  if (typeof value !== 'number') throw invalidInterval(value);
  if (!Number.isInteger(value)) throw intervalOutOfRange(value, 'an integer');
  if (value < 0 || value > 4294967295) {
    throw intervalOutOfRange(value, '>= 0 && <= 4294967295');
  }
}

function invalidEncoding(value: string): TypeError {
  return Object.assign(
    new TypeError(`The argument 'encoding' is invalid encoding. Received '${value}'`),
    { code: 'ERR_INVALID_ARG_VALUE' },
  );
}

type ReadEntry = (path: string) => FileSnapshot;
type WatchReport = readonly [event: WatchEvent, filename: string];
interface Watched {
  /** What to emit since the last call, a listener's arguments each. */
  take(entry: ReadEntry): (readonly unknown[])[];
  /** A watched file's own state differs from the one last reported. */
  changed?(entry: ReadEntry): boolean;
}

/**
 * What `look` read; `undefined`: the owner gave no answer to a read (without isolation: busy for
 * 30 s). That is no "gone": nothing is reported, and the next tick looks again.
 */
function answered<T>(look: () => T): T | undefined {
  try {
    return look();
  } catch (error) {
    if (noCoiOwnerUnanswered(error)) return undefined;
    throw error;
  }
}

/** Every other error is an answer, one that may repeat for ever: a list too large for the ring. */
function absent(error: unknown): void {
  if (noCoiOwnerUnanswered(error)) throw error;
}

/**
 * For one poll: `null` = nothing in the store changed since the last look that ended in the returned
 * call, so there is nothing to read (ADR-0701). The count is taken before the look: what is written
 * during it shows at the next. No answer to the count: the poll looks.
 */
function writesSince(): () => (() => void) | null {
  let seen: number | null = null;
  return () => {
    let count: number | null = null;
    try {
      count = writeCount();
    } catch {
      // Look, as where nobody counts.
    }
    if (count !== null && count === seen) return null;
    return () => {
      seen = count;
    };
  };
}

type ProcessTimers = Pick<SameRealmCallbacks['timers'], 'setInterval' | 'clearInterval'>;

/**
 * One timer for all `fs.watch` watchers of a process with one interval. They compare the same
 * state and report in one turn, as inotify events of one write arrive: chokidar watches a file
 * and its directory, and merges the two reports only within 5 ms. Halfway through the interval
 * the watched files alone are read; one changed = everything reports then.
 */
class WatchPoll {
  private static readonly byProcess = new WeakMap<object, Map<number, WatchPoll>>();

  static join(watcher: FSWatcher, interval: number): WatchPoll {
    const owner = timerOwner();
    const polls = WatchPoll.byProcess.get(owner) ?? new Map<number, WatchPoll>();
    WatchPoll.byProcess.set(owner, polls);
    const poll = polls.get(interval) ?? new WatchPoll(polls, interval);
    polls.set(interval, poll);
    poll.watchers.add(watcher);
    // The newcomer's first reads may have had no answer: a poll at rest looks once more.
    poll.unwritten = writesSince();
    poll.updateRef();
    return poll;
  }

  /** A same-realm child: its own timers hold it alive, its callbacks run as its own. */
  private readonly owner = sameRealmCallbacks();
  private readonly timers: ProcessTimers =
    this.owner?.timers ?? ({ setInterval, clearInterval } as never);
  readonly timer: ReturnType<ProcessTimers['setInterval']>;
  private readonly watchers = new Set<FSWatcher>();
  private readonly queue = pollCallbackQueue();
  private halfway = false;
  private unwritten = writesSince();

  private constructor(
    private readonly polls: Map<number, WatchPoll>,
    private readonly interval: number,
  ) {
    this.timer = this.timers.setInterval(() => this.run(), interval / 2);
    nameTimer(this.timer, undefined); // each watcher has its own name
  }

  private run(): void {
    this.halfway = !this.halfway;
    const looked = this.unwritten();
    if (looked === null) return;
    const read = new Map<string, FileSnapshot>();
    const entry: ReadEntry = (path) => {
      const snapshot = read.get(path) ?? snapshotFile(path, false);
      read.set(path, snapshot);
      return snapshot;
    };
    const changed = (w: FSWatcher) => answered(() => w._watched?.changed?.(entry));
    if (this.halfway && ![...this.watchers].some(changed)) return;
    let whole = true;
    // A directory hears of a write before the file itself does (inotify).
    for (const files of [false, true]) {
      for (const watcher of this.watchers) {
        const watched = watcher._watched;
        if (!watched || files !== !!watched.changed) continue;
        const reports = answered(() => watched.take(entry));
        if (reports) this.deliver(watcher, reports);
        else whole = false;
      }
    }
    if (whole) looked();
  }

  /**
   * As inotify's, a callback for each watcher: its microtasks and its throw come before the next
   * one's. One watcher's own events stay together, as a poll cannot tell their order.
   */
  private deliver(watcher: FSWatcher, reports: (readonly unknown[])[]): void {
    if (reports.length === 0) return;
    const emit = () => {
      // What a throw leaves is due before anything the listener queued.
      if (reports.length > 1) this.deliver(watcher, reports);
      for (let report = reports.shift(); report; report = reports.shift()) {
        if (this.watchers.has(watcher))
          runInFrame(watcher._frame, watcher.emit, watcher, ['change', ...report]);
      }
    };
    const { owner } = this;
    this.queue(owner ? () => owner.invoke(emit) : emit);
  }

  leave(watcher: FSWatcher): void {
    if (!this.watchers.delete(watcher)) return;
    if (this.watchers.size > 0) this.updateRef();
    else {
      this.timers.clearInterval(this.timer);
      this.polls.delete(this.interval);
    }
  }

  /** The timer holds the realm while any watcher does (keepalive-counted by `installTimerGlobals`). */
  updateRef(): void {
    const timer = this.timer as { ref?: () => unknown; unref?: () => unknown };
    for (const watcher of this.watchers) if (watcher._refed) return void timer.ref?.();
    timer.unref?.();
  }
}

export class FSWatcher extends EventEmitter {
  private poll: WatchPoll | null = null;
  private closed = false;
  private detach: (() => void)[] = [];
  private listed = false;
  /** @internal */
  _refed = true;
  /** @internal */
  _watched: Watched | undefined;
  /** @internal The poll is shared; a handle calls back in the store it was made in. */
  readonly _frame = asyncContext.c;
  /** @internal On Linux Node's own watcher of a tree says `close` at once, inotify's in a tick. */
  _recursive = false;

  /** @internal — used by fs.watch */
  _start(watched: Watched, interval: number, signal?: AbortSignal): void {
    this._watched = watched;
    this.poll = WatchPoll.join(this, interval);
    this.list();
    this.detach.push(
      onTimerScopeDispose(this.poll.timer, () => {
        this.stop();
        retireEventEmitterListeners(this);
      }),
    );
    this._closeOn(signal);
  }

  /** @internal */
  _closeOn(signal: AbortSignal | undefined): void {
    if (!signal) return;
    const abort = () => this.close();
    if (signal.aborted) {
      // Its `close` event comes in a tick either way.
      if (this._recursive) deferTick(abort);
      else abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    this.detach.push(() => signal.removeEventListener('abort', abort));
  }

  private stop(): void {
    this.closed = true;
    for (const detach of this.detach.splice(0)) detach();
    this.poll?.leave(this);
    this.poll = null;
    this.list();
    this._watched = undefined;
  }

  /** `process.getActiveResourcesInfo()` has one for each watcher; a same-realm child's timers count for it. */
  private list(): void {
    const on = this.poll !== null && this._refed && !sameRealmCallbacks();
    if (on === this.listed) return;
    this.listed = on;
    name('FSEventWrap', on ? 1 : -1);
  }

  close(): void {
    if (this.closed) return;
    this.stop();
    if (this._recursive) this.emit('close');
    else deferTick(() => this.emit('close'));
  }

  ref(): this {
    this._refed = true;
    this.poll?.updateRef();
    this.list();
    return this;
  }
  unref(): this {
    this._refed = false;
    this.poll?.updateRef();
    this.list();
    return this;
  }
}

interface FileSnapshot {
  isSymbolicLink?: boolean;
  metadata?: import('@riftydev/vfs').StatMetadata;
  atime?: number;
  nlink?: number;
  mode?: number;
  exists: boolean;
  size: number;
  mtime: number;
  isFile: boolean;
  isDirectory: boolean;
}

const snapshotOf = (s: ReturnType<ReturnType<typeof syncMirror>['statSync']>): FileSnapshot => ({
  ...s,
  exists: true,
  size: s.size ?? 0,
  mtime: s.mtime ?? 0,
  isFile: s.isFile,
  isDirectory: s.isDirectory,
});

/** A directory's entry is its own (a link not followed: inotify watches the directory, not the targets). */
function snapshotFile(p: string, follow = true): FileSnapshot {
  try {
    return snapshotOf(follow ? syncMirror().statSync(p) : syncMirror().lstatSync(p));
  } catch (error) {
    absent(error);
    return { exists: false, size: 0, mtime: 0, isFile: false, isDirectory: false };
  }
}

/**
 * Full-snapshot comparison (review 2026-07-05 handoff #4): size/mtime alone
 * miss existence flips and file↔dir swaps — OPFS entries can legitimately
 * carry size 0 / mtime 0, making those transitions otherwise invisible.
 */
// TODO(backlog: runtime-js/fs-watch-ctime) A ctime-only chown escapes both comparisons.
function snapshotChanged(a: FileSnapshot, b: FileSnapshot): boolean {
  return (
    a.exists !== b.exists ||
    a.isFile !== b.isFile ||
    a.isDirectory !== b.isDirectory ||
    a.size !== b.size ||
    a.mtime !== b.mtime ||
    a.mode !== b.mode
  );
}

/**
 * A `change` for Node's `fs.watch`: a write (IN_MODIFY) or a chmod (IN_ATTRIB). A directory's times
 * and size follow its entries: no event of its own.
 */
function contentOrModeChanged(a: FileSnapshot, b: FileSnapshot): boolean {
  return a.mode !== b.mode || (!b.isDirectory && (a.mtime !== b.mtime || a.size !== b.size));
}

/** Existence or kind change — Node's `fs.watch` reports these as 'rename'. */
function kindChanged(a: FileSnapshot, b: FileSnapshot): boolean {
  return a.exists !== b.exists || a.isFile !== b.isFile || a.isDirectory !== b.isDirectory;
}

/**
 * Snapshot of a directory's children keyed by the path RELATIVE to the watch
 * root — one name deep without `recursive`, the whole subtree with it (the
 * relative key is exactly the `filename` Node hands recursive listeners).
 */
function snapshotDir(
  root: string,
  recursive: boolean,
  entry: ReadEntry = (path) => snapshotFile(path, false),
): Map<string, FileSnapshot> {
  const out = new Map<string, FileSnapshot>();
  const walk = (abs: string, rel: string): void => {
    let entries: readonly { name: string; isDirectory: boolean }[];
    try {
      entries = syncMirror().readdirSync(abs);
    } catch (error) {
      absent(error);
      return;
    }
    for (const { name, isDirectory } of entries) {
      const childAbs = joinPath(abs, name);
      const childRel = rel === '' ? name : `${rel}/${name}`;
      out.set(childRel, entry(childAbs));
      if (recursive && isDirectory) walk(childAbs, childRel);
    }
  };
  walk(root, '');
  return out;
}

export function watch(
  path: string,
  optionsOrListener?: WatchOptions | WatchListener | string | null,
  listener?: WatchListener,
): FSWatcher {
  let opts: WatchOptions;
  let cb: WatchListener | undefined;
  if (typeof optionsOrListener === 'function') {
    opts = {};
    cb = optionsOrListener;
  } else if (typeof optionsOrListener === 'string') {
    opts = { encoding: optionsOrListener };
    cb = listener;
  } else {
    // `null` means default options in Node (probed v24), same as undefined.
    if (optionsOrListener !== undefined && optionsOrListener !== null) {
      if (typeof optionsOrListener !== 'object') throw invalidOptions(optionsOrListener);
    }
    opts = optionsOrListener ?? {};
    cb = listener;
  }
  if (cb !== undefined && typeof cb !== 'function') throw invalidListener(cb);

  // Node's observable order (probed v24, observable-order axis): an INVALID
  // encoding value fails in option parsing — before target existence…
  const enc = opts.encoding;
  if (enc !== undefined && enc !== 'buffer' && !Buffer.isEncoding(enc)) {
    throw invalidEncoding(enc);
  }

  const { throwIfNoEntry } = opts;
  if (opts.recursive && throwIfNoEntry != null)
    validateBoolean(throwIfNoEntry, 'options.throwIfNoEntry');

  let target = '';
  const watcher = new FSWatcher();
  watcher._recursive = opts.recursive === true;

  if (cb) watcher.on('change', cb as (...args: unknown[]) => void);

  // …then a missing target is ENOENT/watch (valid-encoding requests included)…
  let own: FileSnapshot;
  try {
    const look = () => {
      target = followedPath(path);
      return snapshotOf(syncMirror().statSync(target));
    };
    // No answer (without isolation: owner busy 30 s) → asked once more, as `watchFile`'s first stat.
    own = answered(look) ?? look();
  } catch (err) {
    // None again: no "missing" — the transport's error, never a watcher that tells nothing.
    if (noCoiOwnerUnanswered(err)) throw err;
    // On Linux Node's own recursive watcher takes a missing target unless told not to throw.
    if (opts.recursive) {
      const at = resolve(pathToString(path));
      const missing = toNodeFsError(err, 'stat', at) as NodeJS.ErrnoException;
      if (throwIfNoEntry !== false || missing.code !== 'ENOENT') {
        watcher._closeOn(opts.signal);
        return watcher;
      }
      throw Object.assign(missing, { filename: at });
    }
    // Node's `uvException`: an empty path is no `path` property (an empty Buffer's message still
    // quotes it, a string's does not).
    const empty = pathToString(path) === '';
    const error = toNodeFsError(err, 'watch', empty && typeof path === 'string' ? undefined : path);
    const quiet = throwIfNoEntry !== undefined && !throwIfNoEntry;
    if (quiet && (error as { code?: unknown }).code === 'ENOENT') {
      watcher._closeOn(opts.signal);
      return watcher;
    }
    if (empty) Reflect.deleteProperty(error as object, 'path');
    throw error;
  }

  // …and only where Node itself would SUCCEED does the rifty gap fire:
  // 'buffer' filenames (and other valid-but-unmodelled encodings) are loud,
  // never a silently-still-utf8 string. Gap throws replace Node's success
  // path, not its error path.
  if (enc !== undefined && enc !== 'utf8' && enc !== 'utf-8') {
    throw new NotImplementedError(`fs.watch.encoding:'${enc}'`);
  }

  // rifty extension (poll interval) — validated last, after every Node-visible check.
  const interval = opts.interval ?? 250;
  assertInterval(interval);

  let watched: Watched;
  if (own.isDirectory) {
    const recursive = opts.recursive ?? false;
    let prev = answered(() => snapshotDir(target, recursive));
    watched = {
      take(entry) {
        const next = snapshotDir(target, recursive, entry);
        const old = prev ?? next;
        const reports: WatchReport[] = [];
        // additions / deletions
        for (const name of next.keys()) {
          if (!old.has(name)) {
            reports.push(['rename', name]);
          }
        }
        for (const name of old.keys()) {
          if (!next.has(name)) {
            reports.push(['rename', name]);
          }
        }
        // modifications; a file↔dir swap under the same name is a 'rename'
        for (const [name, snap] of next) {
          const was = old.get(name);
          if (!was) continue;
          if (kindChanged(was, snap)) {
            reports.push(['rename', name]);
          } else if (contentOrModeChanged(was, snap)) {
            reports.push(['change', name]);
          }
        }
        prev = next;
        return reports;
      },
    };
  } else {
    let prev = own;
    const filename = basename(target);
    const read = (entry: ReadEntry): FileSnapshot => {
      const link = entry(target);
      return link.isSymbolicLink ? snapshotFile(target) : link;
    };
    watched = {
      changed(entry) {
        const next = read(entry);
        return kindChanged(prev, next) || contentOrModeChanged(prev, next);
      },
      take(entry) {
        const old = prev;
        const next = read(entry);
        prev = next;
        if (kindChanged(old, next)) return [['rename', filename]];
        return next.exists && contentOrModeChanged(old, next) ? [['change', filename]] : [];
      },
    };
  }
  watcher._start(watched, interval, opts.signal);

  // Node parity: persistent:false watchers don't keep the realm alive. The
  // poll timer's keepalive handle makes unref() real, not a stub (see FSWatcher).
  if (opts.persistent === false) watcher.unref();

  return watcher;
}

// ─── fs.watchFile / fs.unwatchFile ────────────────────────────────────────

export interface WatchFileOptions {
  interval?: number;
  /** The first watcher of a path decides, as in Node (one StatWatcher per path). */
  bigint?: boolean;
  /** `false` unrefs the poll timer (Node parity) — an ignored field would lie. */
  persistent?: boolean;
}

type WatchFileListener = (curr: Stats | BigIntStats, prev: Stats | BigIntStats) => void;
type AnyWatchFileListener =
  | ((curr: Stats, prev: Stats) => void)
  | ((curr: BigIntStats, prev: BigIntStats) => void);

function invalidWatchFileListener(value: unknown): TypeError {
  return Object.assign(
    new TypeError(
      `The "listener" argument must be of type function. Received ${receivedType(value)}`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

function assertWatchFileOptions(opts: WatchFileOptions): void {
  assertInterval(opts.interval);
}

interface PollEntry {
  timer: ReturnType<typeof setInterval>;
  listeners: PollListener[];
  /** The last stat of the file while it existed (zeros before): every call's `prev` (libuv fs-poll). */
  last: FileSnapshot;
  /** The last call said "missing": none again until the file is back (Node: again once the error's code changes). */
  missing: boolean;
  bigint: boolean;
}

interface PollListener {
  readonly callback: WatchFileListener;
  detachScope(): void;
}

/**
 * Node hands watchFile listeners real `fs.Stats` (missing target = all-zero
 * Stats, `mtime` a Date at epoch 0 — probed v24). Reuse THE Stats class every
 * stat surface returns — the previous bespoke `StatsLike` twin drifted
 * (number `mtime`, no `mtimeMs`/`isSymbolicLink`; review 2026-07-06).
 */
function toStats(snap: FileSnapshot, bigint: boolean): Stats | BigIntStats {
  const stats = new Stats({
    ...snap,
    isFile: snap.isFile,
    isDirectory: snap.isDirectory,
    size: snap.size,
    mtime: snap.mtime,
  });
  return shapeStats(stats, { bigint });
}

const pollers = new Map<string, PollEntry>();

function addPollListener(target: string, entry: PollEntry, callback: WatchFileListener): void {
  const listener: PollListener = { callback, detachScope: () => {} };
  entry.listeners.push(listener);
  listener.detachScope = onTimerScopeDispose(entry.timer, () => {
    entry.listeners = entry.listeners.filter((candidate) => candidate !== listener);
    if (entry.listeners.length === 0 && pollers.get(target) === entry) {
      clearInterval(entry.timer);
      pollers.delete(target);
    }
  });
}

export function watchFile(path: string, listener: (curr: Stats, prev: Stats) => void): void;
export function watchFile(
  path: string,
  options: WatchFileOptions & { bigint: true },
  listener: (curr: BigIntStats, prev: BigIntStats) => void,
): void;
export function watchFile(
  path: string,
  options: WatchFileOptions | null | undefined,
  listener: (curr: Stats, prev: Stats) => void,
): void;
export function watchFile(
  path: string,
  optionsOrListener?: WatchFileOptions | AnyWatchFileListener | null,
  listener?: AnyWatchFileListener,
): void {
  let opts: WatchFileOptions;
  let cb: WatchFileListener;
  if (typeof optionsOrListener === 'function') {
    opts = {};
    cb = optionsOrListener as WatchFileListener;
  } else {
    if (!optionsOrListener || typeof optionsOrListener !== 'object') {
      throw invalidWatchFileListener(optionsOrListener);
    }
    if (typeof listener !== 'function') throw invalidWatchFileListener(listener);
    opts = optionsOrListener;
    // The path's first watcher picks the shape for every listener (Node).
    cb = listener as WatchFileListener;
  }
  assertWatchFileOptions(opts);
  // Node's `watchFile`: `path.resolve` (lexical; `''` the cwd), each poll a `stat` of that.
  const target = watchedFile(path);
  const interval = opts.interval ?? 5007;
  const existing = pollers.get(target);
  if (existing) {
    addPollListener(target, existing, cb);
    return;
  }
  // The base every poll compares with (Node's first stat). No answer (without isolation: owner busy
  // 30 s) → asked once more; none again → the transport's error, as `statSync`.
  const initial = answered(() => snapshotFile(target)) ?? snapshotFile(target);
  const unwritten = writesSince();
  const tell = (curr: FileSnapshot, prev: FileSnapshot) => {
    for (const { callback } of entry.listeners.slice())
      callback(toStats(curr, entry.bigint), toStats(prev, entry.bigint));
  };
  // Missing at the first stat: Node's zeroed call comes after it, not at the first interval. Armed
  // before the poll: an interval of 0 or 1 is due as soon.
  if (!initial.exists) {
    // A same-realm child's own timer: it stays for the call, which runs as its own (`WatchPoll`).
    const first = (sameRealmCallbacks()?.timers.setTimeout ?? setTimeout)(() => {
      if (pollers.get(target) !== entry) return;
      entry.missing = true;
      tell(initial, initial);
    }, 0);
    nameTimer(first, undefined); // the `StatWatcher` is the one resource, as Node's
  }
  const entry: PollEntry = {
    timer: setInterval(() => {
      const looked = unwritten();
      if (looked === null) return;
      const next = answered(() => snapshotFile(target));
      if (!next) return;
      looked();
      const prev = entry.last;
      if (!next.exists) {
        // Gone (or missing from the start): one zeroed `curr`, `prev` the file as it last was.
        if (entry.missing) return;
        entry.missing = true;
      } else {
        const back = entry.missing;
        entry.missing = false;
        entry.last = next;
        if (!back && !snapshotChanged(prev, next)) return;
      }
      tell(next, prev);
    }, interval),
    listeners: [],
    last: initial,
    missing: false,
    bigint: opts.bigint === true,
  };
  if (opts.persistent === false) {
    (entry.timer as { unref?: () => unknown }).unref?.();
  }
  nameTimer(entry.timer, 'StatWatcher');
  pollers.set(target, entry);
  addPollListener(target, entry, cb);
}

/**
 * Node's `watchFile` path: `getValidatedPath` (a file URL taken, a NUL refused, bytes too), then
 * `path.resolve` — which refuses bytes (`paths[0]`), as Node.
 */
function watchedFile(path: string): string {
  const given: unknown = path;
  const text = pathToString(path);
  return resolve((given instanceof Uint8Array ? given : text) as string);
}

export function unwatchFile(path: string, listener?: WatchFileListener): void {
  const target = watchedFile(path);
  const entry = pollers.get(target);
  if (!entry) return;
  if (listener) {
    for (const registered of entry.listeners) {
      if (registered.callback === listener) registered.detachScope();
    }
    entry.listeners = entry.listeners.filter((registered) => registered.callback !== listener);
    if (entry.listeners.length > 0) return;
  }
  clearInterval(entry.timer);
  pollers.delete(target);
}
