/** Node timers, scheduled one host turn at a time. */
import { isWorker, primordials, resistingOnceOptions } from '@riftydev/io';
import {
  type InspectOptions,
  asyncContext,
  bindFrame,
  closeTurn,
  inspect,
  installedProxyIdentity,
  keepTimers,
  openTurn,
  runInFrame,
  turnEvents,
  turnMustWait,
} from '@riftydev/io/internal';
import { AbortError } from '../internal/abort-error.ts';
import { ref as keepaliveRef, unref as keepaliveUnref } from '../internal/event-loop-keepalive.ts';
import { invalidCallback } from '../internal/node-received.ts';
import { type SameRealmCallbacks, sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { isActiveProcessExiting } from './process-lifecycle-events.ts';
import { createDueReads } from './timers-due.ts';
import { type Arming, immediatesFirst } from './timers-poll.ts';

const { SymbolDispose: dispose } = primordials;
const asyncId = Symbol('asyncId');

/** Node's `Immediate`: the callback's `this`; `_onImmediate` is null once run or cleared. */
class Immediate {
  _onImmediate: ((...a: unknown[]) => void) | null;
  readonly [asyncId]: number;
  constructor(id: number, callback: (...a: unknown[]) => void) {
    this._onImmediate = callback;
    this[asyncId] = id;
  }

  ref(): this {
    holdLoop(pending(this), true);
    return this;
  }

  unref(): this {
    holdLoop(pending(this), false);
    return this;
  }

  hasRef(): boolean {
    return pending(this)?.refed === true;
  }
}
Object.assign(Immediate.prototype, {
  [dispose](this: Immediate): void {
    clearImmediate(this);
  },
});

type ImmediateHandle = Immediate;
const reflectApply = Reflect.apply;

type HostTimeout = ReturnType<typeof globalThis.setTimeout>;
interface HostTimerRefHooks {
  ref?: () => unknown;
  unref?: () => unknown;
}

// Capture host timers BEFORE installTimerGlobals can overwrite globals.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const hostClearTimeout = globalThis.clearTimeout.bind(globalThis);
const now = performance.now.bind(performance);
const dateNow = Date.now;
const max = Math.max;
const create = Object.create;
const SafeSet = primordials.SafeSet as SetConstructor;
const { MathTrunc: trunc } = primordials;
const refed = Symbol('refed');
const hasPrimitive = Symbol('kHasPrimitive');
const triggerId = Symbol('triggerId');
const contextFrame = Symbol('kAsyncContextFrame');
const frameOf = (timer: Timeout): object | null =>
  (timer[contextFrame] as object | undefined) ?? null;
type Callback = (...args: unknown[]) => void;
const customInspect = Symbol.for('nodejs.util.inspect.custom');
type Link = TimersList | Timeout;
type TimerLike = {
  _onTimeout?: unknown;
  _destroyed?: boolean;
  _idleTimeout?: number;
  _idlePrev?: TimerLike | null;
  _idleNext?: TimerLike | null;
};

class TimersList {
  constructor(readonly msecs: number) {}
}
// Node v24.16.0 lib/timers.js and internal/timers.js. Each logical process owns
// its armed timers and primitive ids. Only coercion publishes an id to clear*.
type ChildTimers = Pick<SameRealmCallbacks, 'invoke' | 'wake' | 'retired'>;
type TimerBoundary = { id: number; retired: boolean; parent?: TimerBoundary };

export function createTimerScope(child?: ChildTimers) {
  const known: Record<string, Timeout> = create(null);
  const scope = {
    child,
    // The frame outside `invoke`: the child's `'uncaughtException'` listeners run in it too.
    dispatch: child
      ? (timer: Timeout) =>
          runInFrame(frameOf(timer), () => child.invoke(() => fire(timer)), undefined, [])
      : fire,
    known,
    armed: new SafeSet<Timeout>(),
    refs: 0,
    boundary: undefined as TimerBoundary | undefined,
    /** The last retired boundary: a fatal entry's exit outlives its own (`clearTimers`). */
    retiredSince: undefined as number | undefined,
    currentId: 1,
    nextId: 2,
    setTimeout(callback: Callback, after?: number, ...args: unknown[]) {
      return new Timeout(callback, after, args.length ? args : undefined, false, true, scope);
    },
    setInterval(callback: Callback, repeat?: number, ...args: unknown[]) {
      return new Timeout(callback, repeat, args.length ? args : undefined, true, true, scope);
    },
    clearTimeout(timer: unknown) {
      const id = typeof timer === 'number' || typeof timer === 'string';
      const item = (id ? known[timer] : timer) as TimerLike | null;
      if (!item || (!id && !item._onTimeout)) return;
      item._onTimeout = null;
      const handle = timeoutOf(item);
      if (handle) destroy(handle, true);
      else if (!item._destroyed) {
        item._destroyed = true;
        if (item._idleNext) item._idleNext._idlePrev = item._idlePrev!;
        if (item._idlePrev) item._idlePrev._idleNext = item._idleNext!;
        item._idleNext = null;
        item._idlePrev = null;
        item._idleTimeout = -1;
      }
    },
    clearInterval(timer: unknown) {
      scope.clearTimeout(timer);
    },
    setImmediate(callback: Callback, ...args: unknown[]) {
      return queueImmediate(callback, args, scope, 'Immediate');
    },
    retire(boundary = 0) {
      primordials.SetPrototypeForEach(scope.armed, (timer) => disposeSince(timer, boundary));
      // Coercion can publish an already-destroyed handle.
      for (const key in known) if (+key >= boundary) delete known[key];
      if (!child) return;
      for (const item of immediates.values()) if (item.scope === scope) clearImmediate(item.handle);
    },
  };
  return scope;
}

type Scope = ReturnType<typeof createTimerScope>;

/** The reused SDK process can reset its exit flag before a final microtask. */
export function currentTimerBoundary(): { readonly retired: boolean } | undefined {
  return root.boundary;
}

export function captureTimerBoundary(): number {
  const id = root.nextId++;
  root.boundary = { id, retired: false, parent: root.boundary };
  return id;
}

export function clearTimersSince(boundary: number): void {
  while (root.boundary && root.boundary.id >= boundary) {
    root.boundary.retired = true;
    root.boundary = root.boundary.parent;
  }
  root.retiredSince = boundary;
  root.retire(boundary);
}

/** @internal — one key per process, a run of a reused realm too: what retires the timers it arms now. */
export function timerOwner(): object {
  const scope = sameRealmCallbacks()?.timers ?? root;
  return scope.boundary ?? scope;
}

/** @internal — a watcher can add a new listener to a pre-invocation timer. */
export function onTimerScopeDispose(handle: unknown, dispose: () => void): () => void {
  const timer = timeoutOf(handle);
  return timer ? onDispose(timer, dispose) : () => {};
}

let timeoutOf: (value: unknown) => Timeout | undefined;
let arming: (timer: Timeout) => Arming;
let fire: (timer: Timeout) => void;
let destroy: (timer: Timeout, cleared?: boolean) => void;
let disposeSince: (timer: Timeout, boundary: number) => void;
let onDispose: (timer: Timeout, dispose: () => void) => () => void;
/** @internal `process.getActiveResourcesInfo()` names a timer of rifty's own so. */
export let nameTimer: (handle: unknown, kind: string | undefined) => void;

class Timeout {
  _idleTimeout: number;
  _idlePrev: Link | null = this;
  _idleNext: Link | null = this;
  _idleStart: number | null = null;
  _onTimeout: Callback | null;
  _timerArgs: unknown[] | undefined;
  _repeat: number | null;
  _destroyed = false;
  [refed]: boolean;
  [hasPrimitive] = false;
  [asyncId]: number;
  [triggerId]: number;
  [contextFrame]: unknown;
  readonly #scope: Scope;
  #owner?: TimerBoundary;
  #raw: HostTimeout | undefined | null;
  #arming: Arming | undefined;
  #held: boolean;
  #id: number;
  #coerced = false;
  #kind: string | undefined = 'Timeout';
  #disposers?: Record<string, () => void>;

  constructor(
    callback: Callback,
    delay: number | undefined,
    args: unknown[] | undefined,
    repeat: boolean,
    ref: boolean,
    owner: Scope | undefined = undefined,
  ) {
    if (typeof callback !== 'function') throw invalidCallback(callback);
    const requested = delay === undefined ? 0 : delay * 1;
    const after = requested >= 1 && requested <= 0x7fffffff ? requested : 1;
    this._idleTimeout = after;
    this._onTimeout = callback;
    this._timerArgs = args;
    this._repeat = repeat ? after : null;
    this.#held = !!ref;
    this[refed] = ref;
    const scope = owner ?? sameRealmCallbacks()?.timers ?? root;
    this.#scope = scope;
    this.#owner = scope.boundary;
    this.#id = scope.nextId++;
    this[asyncId] = this.#id;
    this[triggerId] = scope.currentId;
    this[contextFrame] = asyncContext.c ?? undefined; // as Node's reads
    if (owner) this.#arm(trunc(after), undefined, requested < 1);
  }

  #count(delta: number) {
    const scope = this.#scope;
    if (scope.child) {
      scope.refs += delta;
      scope.child.wake();
    } else if (delta > 0) keepaliveRef(this.#kind);
    else keepaliveUnref(this.#kind);
  }

  // Armed = own host handle + own hold if refed. The scope set is only for retirement.
  #disarm() {
    if (this.#raw == null) return;
    hostClearTimeout(this.#raw);
    this.#raw = undefined;
    if (this.#held) this.#count(-1);
    this.#scope.armed.delete(this);
    dueReads.settle(); // Cleared, refreshed, run or retired: due no more.
  }

  get #retired() {
    return this.#owner?.retired || this.#scope.child?.retired();
  }

  #arm(ms: number, start?: number, zero = false) {
    const scope = this.#scope;
    if (this.#retired) return;
    const revive = this.#raw === null;
    this.#disarm();
    const time = trunc(now());
    const stamp = start ?? time;
    const delay = zero ? 0 : max(1, ms + stamp - time);
    const raw = hostSetTimeout(scope.dispatch, delay, this);
    this.#raw = raw;
    this.#arming = phases?.arm(stamp + ms, this._onTimeout);
    scope.armed.add(this);
    if (this.#held) this.#count(1);
    else if (typeof raw === 'object') (raw as HostTimerRefHooks).unref?.();
    if (revive) {
      this.#id = scope.nextId++;
      this[asyncId] = this.#id;
      this[triggerId] = scope.currentId;
      this[contextFrame] = asyncContext.c ?? undefined;
      this._destroyed = false;
    }
    this._idlePrev = this._idleNext = new TimersList(ms);
    this._idleStart = stamp;
  }

  static {
    timeoutOf = (v) => {
      if (typeof v !== 'object' || !v) return;
      let current: object = v;
      while (!(#scope in current)) {
        const target = installedProxyIdentity()?.targetOf(current);
        if (!target) return;
        current = target;
      }
      return current;
    };
    arming = (timer) => timer.#arming!;
    nameTimer = (handle, kind) => {
      const timer = timeoutOf(handle);
      if (!timer) return;
      if (timer.#raw != null && timer.#held && !timer.#scope.child) {
        keepaliveRef(kind);
        keepaliveUnref(timer.#kind);
      }
      timer.#kind = kind;
    };
    destroy = (timer, cleared) => {
      if (timer.#raw === null) return;
      timer.#disarm();
      timer.#raw = null;
      delete timer.#scope.known[timer.#id];
      timer.#disposers = undefined;
      timer._destroyed = true;
      if (cleared) {
        timer._idlePrev = timer._idleNext = null;
        timer._idleTimeout = -1;
      }
    };
    onDispose = (timer, fn) => {
      if (timer.#raw === null || timer.#retired) return () => {};
      const id = timer.#scope.nextId++;
      timer.#disposers ??= create(null) as Record<string, () => void>;
      const disposers = timer.#disposers;
      disposers[id] = fn;
      return () => {
        delete disposers[id];
      };
    };
    disposeSince = (timer, boundary) => {
      if (timer.#id >= boundary) {
        timer.#owner = { id: boundary, retired: true };
        timer.#disarm();
      }
      const disposers = timer.#disposers;
      for (const id in disposers) {
        if (+id < boundary) continue;
        const dispose = disposers[id]!;
        delete disposers[id];
        dispose();
      }
    };
    // A dying process runs no timer of its own: one armed since its invocation's boundary (the id
    // `disposeSince` compares; the retired one once it is gone), all where none was. An older one
    // is the realm's and runs.
    const dying = (timer: Timeout) => {
      if (!isActiveProcessExiting()) return false;
      const scope = timer.#scope;
      const since = scope.boundary?.id ?? scope.retiredSince;
      return since === undefined || timer.#id >= since;
    };
    // Keep the host frame anonymous in a callback's stack.
    fire = createDispatch();
    function createDispatch() {
      return (timer: Timeout) => {
        const scope = timer.#scope;
        const raw = timer.#raw;
        // Behind the ticks: unless it ran, was cleared or refreshed by then.
        if (turnMustWait(() => timer.#raw === raw && scope.dispatch(timer))) return;
        dueReads.enter();
        phases?.fires(timer);
        // An interval holds on through its callback: one hold, not a new one each time (`awaitDrain`'s cap).
        const holdsOn = timer._repeat !== null && timer.#held && !scope.child;
        if (holdsOn) keepaliveRef();
        timer.#disarm();
        timer._idlePrev = timer._idleNext = null;
        const callback = timer._onTimeout;
        if (!callback || dying(timer)) {
          if (timer.#raw === undefined) destroy(timer);
          if (holdsOn) keepaliveUnref();
          dueReads.ran();
          return;
        }
        const start = timer._repeat ? trunc(now()) : undefined;
        const previous = scope.currentId;
        scope.currentId = timer.#id;
        const turn = openTurn();
        let returned = false;
        try {
          const args = timer._timerArgs ?? [];
          if (timer._timerArgs === undefined && typeof callback !== 'function')
            throw new primordials.TypeError('timer._onTimeout is not a function');
          runInFrame(frameOf(timer), callback, timer, args);
          returned = true;
        } finally {
          scope.currentId = previous;
          const repeat = timer._repeat;
          try {
            if (repeat && timer._idleTimeout !== -1 && !dying(timer)) {
              timer._idleTimeout = repeat;
              timer.#arm(trunc(repeat), start);
            } else if (timer.#raw === undefined) destroy(timer);
          } finally {
            if (holdsOn) keepaliveUnref();
            // Whatever a program made of `_repeat`: the realm runs on.
            closeTurn(turn, returned);
            dueReads.ran();
          }
        }
      };
    }
  }

  refresh(): this {
    const delay = this._idleTimeout;
    if (delay !== undefined && !(delay < 0)) timeoutOf(this)!.#arm(trunc(delay));
    return this;
  }

  #setRef(ref: boolean) {
    if (this.#held === ref) return;
    this.#held = ref;
    if (this.#raw != null) {
      this.#count(ref ? 1 : -1);
      if (typeof this.#raw === 'object')
        (this.#raw as HostTimerRefHooks)[ref ? 'ref' : 'unref']?.();
    }
    this[refed] = ref;
  }

  unref(): this {
    timeoutOf(this)!.#setRef(false);
    return this;
  }

  ref(): this {
    timeoutOf(this)!.#setRef(true);
    return this;
  }

  hasRef(): boolean {
    return timeoutOf(this)!.#held;
  }

  close(): this {
    (sameRealmCallbacks()?.timers ?? root).clearTimeout(this);
    return this;
  }

  static {
    // biome-ignore lint/complexity/noThisInStatic: a class self-reference makes esbuild name it _Timeout in guest errors.
    const proto = this.prototype;
    Object.defineProperty(proto, customInspect, {
      // Node v24 internal/timers.
      value: {
        [customInspect](this: object, _: number, options: InspectOptions): string {
          return inspect(this, { ...options, depth: 0, customInspect: false });
        },
      }[customInspect],
      configurable: true,
      writable: true,
    });
    Object.assign(proto, {
      [dispose](this: Timeout): void {
        (sameRealmCallbacks()?.timers ?? root).clearTimeout(this);
      },

      [Symbol.toPrimitive](this: Timeout): number {
        const timer = timeoutOf(this)!;
        const id = timer.#id;
        if (!timer.#coerced) {
          timer.#coerced = true;
          if (!timer.#retired) timer.#scope.known[id] = timer;
          this[hasPrimitive] = true;
        }
        return id;
      },
    });
  }
}
Object.defineProperty(Timeout.prototype, 'close', { enumerable: true });

const root = createTimerScope();
export const { setTimeout, setInterval, clearTimeout, clearInterval } = root;
const loopNow = () => trunc(now());
const dueReads = createDueReads(root.armed, loopNow);
/** @internal `read` once the timers due now have run: a signal kept for a loop that goes on. */
export const afterDueTimers = dueReads.after;

// ADR-0085: setImmediate queue rep + check-phase drain-order contract.
// `./builtins/timers` is a PUBLIC cross-package subpath export (ADR-0018), so
// the drain order is a contract, not an internal detail.
//
// Rep: a Map<id, item> keyed by the monotonic id. ids are positive integers, so
// a Map iterates them in numeric-ascending = insertion order → FIFO drain for
// free. clearImmediate is O(1) (`delete`), replacing the old O(n) findIndex+splice.
//
// Drain: EXACTLY ONE immediate per host turn, the turn bound to its id. One turn per setImmediate call ⇒
// the microtask queue drains BETWEEN consecutive immediates — Node check-phase
// parity. A nested setImmediate gets its own (higher-id) turn, serviced later.
// The host turn: the host's own `setImmediate` where it has one (a Node process,
// the isolate host's bridge) — its check phase yields to due timers every loop
// turn, where a Node MessagePort drains up to 1000 messages first; else a
// MessageChannel (Chromium), which keeps setImmediate ahead of a setTimeout(0)
// task; else setTimeout(0) (realm-specific, no check phase).
interface ImmediateItem {
  handle: Immediate;
  /** The process that queued it: it runs there, and holds that one. */
  scope: Scope;
  refed: boolean;
  /** `ref()`'s. */
  kind: string | undefined;
  args: unknown[];
  frame: object | null;
}
const immediates = new Map<number, ImmediateItem>();
let refedImmediates = 0;

/** Its entry while it waits. By number: a proxy of the handle (Vue's `reactive`) is the handle, as in Node. */
function pending(handle: ImmediateHandle | undefined): ImmediateItem | undefined {
  return handle?._onImmediate ? immediates.get(handle[asyncId]) : undefined;
}

function holdLoop(item: ImmediateItem | undefined, to: boolean): void {
  if (item === undefined || item.refed === to) return;
  item.refed = to;
  if (to) {
    if (++refedImmediates === 1) refImmediateHost?.();
    keepaliveRef(item.kind);
  } else {
    if (--refedImmediates === 0) unrefImmediateHost?.();
    keepaliveUnref(item.kind);
  }
  const { child } = item.scope;
  if (child) {
    item.scope.refs += to ? 1 : -1;
    child.wake();
  }
}

/** Node's processImmediate: `immediate._onImmediate(...argv)`, then `_onImmediate = null`. */
function runImmediate(item: ImmediateItem): void {
  const callback = item.handle._onImmediate;
  if (callback === null) return;
  const turn = openTurn();
  let returned = false;
  try {
    const { child } = item.scope;
    // Inside the frame: the child's `'uncaughtException'` listeners run in it too.
    const run = child && (() => child.invoke(() => reflectApply(callback, item.handle, item.args)));
    runInFrame(item.frame, run ?? callback, item.handle, item.args);
    returned = true;
  } finally {
    item.handle._onImmediate = null;
    closeTurn(turn, returned);
  }
}
let nextImmediateId = 1;

const hostSetImmediate: ((fn: () => void) => unknown) | null =
  typeof globalThis.setImmediate === 'function' ? globalThis.setImmediate.bind(globalThis) : null;
const channel: MessageChannel | null =
  hostSetImmediate === null && typeof MessageChannel === 'function' ? new MessageChannel() : null;
// Native Node test/embedding hosts auto-ref onmessage. Chromium lifetime is
// already owned by keepaliveRef; never invoke the guest MessagePort ref shim.
const nativeImmediatePort = !isWorker()
  ? (channel?.port1 as HostTimerRefHooks | undefined)
  : undefined;
const refImmediateHost = nativeImmediatePort?.ref?.bind(nativeImmediatePort);
const unrefImmediateHost = nativeImmediatePort?.unref?.bind(nativeImmediatePort);

/** One host turn per immediate, bound to its id: a cleared immediate's turn runs nothing. */
function runImmediateTurn(id: number): void {
  const item = immediates.get(id);
  if (item === undefined || turnMustWait(() => runImmediateTurn(id))) return;
  immediates.delete(id);
  holdLoop(item, false);
  // A dying process runs no later task (a host turn can come before its terminal lands).
  if (isActiveProcessExiting()) return;
  runImmediate(item);
}

if (channel) {
  turnEvents.opensOwnTurn.add(channel.port1);
  channel.port1.onmessage = (event: MessageEvent<number>) => runImmediateTurn(event.data);
  unrefImmediateHost?.();
}
const timersNow = () => sameRealmCallbacks()?.timers ?? root;
const phases = channel && immediatesFirst(immediates, runImmediateTurn, timersNow, arming, loopNow);

function queueImmediate(
  fn: Callback,
  args: unknown[],
  scope: Scope,
  kind?: string,
): ImmediateHandle {
  if (typeof fn !== 'function') throw invalidCallback(fn);
  const id = nextImmediateId++;
  const handle = new Immediate(id, fn);
  const item = { handle, scope, refed: false, kind, args, frame: asyncContext.c };
  immediates.set(id, item);
  // After the entry: a guest's `Map.prototype.set` that throws leaves no hold.
  holdLoop(item, true);
  if (hostSetImmediate) hostSetImmediate(() => runImmediateTurn(id));
  else if (channel) channel.port2.postMessage(id);
  else hostSetTimeout(() => runImmediateTurn(id), 0);
  if (scope.child?.retired()) clearImmediate(handle);
  return handle;
}

export function setImmediate(fn: Callback, ...args: unknown[]): ImmediateHandle {
  return queueImmediate(fn, args, root, 'Immediate');
}

/** @internal The turn a request of Node's thread pool stands for: `kind` as `ref()`'s. */
export function queueRequestTurn(run: () => void, kind?: string): ImmediateHandle {
  return queueImmediate(run, [], root, kind);
}

// An I/O completion's turn (`fs-io-turn.ts`). A Node host delivers it in its poll
// phase (a MessagePort), so the check phase that follows runs the immediates the
// completion queues before any timer, as Node's guarantee; the submitting turn stays
// a check-phase immediate, so timers get their phase every loop turn. Other hosts
// have no phases to tell apart: the immediate queue.
const ioCompletions = new Map<number, { run: () => void; kind: string | undefined }>();
let nextIoCompletionId = 1;
const ioChannel: MessageChannel | null =
  hostSetImmediate !== null && typeof MessageChannel === 'function' ? new MessageChannel() : null;
const ioPort = ioChannel?.port1 as (MessagePort & HostTimerRefHooks) | undefined;
if (ioChannel && ioPort) {
  ioPort.onmessage = (event: MessageEvent<number>) => takeIoCompletion(event.data)?.run();
  ioPort.unref?.();
}

function takeIoCompletion(id: number) {
  const completion = ioCompletions.get(id);
  if (completion === undefined) return undefined;
  ioCompletions.delete(id);
  keepaliveUnref(completion.kind);
  if (ioCompletions.size === 0) ioPort?.unref?.();
  return completion;
}

/** @internal Queue `run` in an I/O completion turn; returns its cancel. */
export function queueIoCompletion(run: () => void, kind?: string): () => void {
  if (ioChannel === null || ioPort === undefined) {
    const handle = queueRequestTurn(run, kind);
    return () => clearImmediate(handle);
  }
  const id = nextIoCompletionId++;
  ioCompletions.set(id, { run: asyncContext.active ? bindFrame(run) : run, kind });
  if (ioCompletions.size === 1) ioPort.ref?.();
  keepaliveRef(kind);
  ioChannel.port2.postMessage(id);
  return () => void takeIoCompletion(id);
}

export function clearImmediate(handle: ImmediateHandle | undefined): void {
  // Only a pending one: inside its own callback Node keeps `_onImmediate` until it returns.
  const item = pending(handle);
  if (item === undefined) return;
  immediates.delete(item.handle[asyncId]);
  item.handle._onImmediate = null;
  holdLoop(item, false);
}

/** Test-only: a parity case ends, and with it its immediates and its pools' completions. */
export function clearQueuedTurns(): void {
  for (const { handle } of immediates.values()) clearImmediate(handle);
  for (const id of ioCompletions.keys()) takeIoCompletion(id);
}

export const timers = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
  get promises() {
    return timersPromises;
  },
};

// ───────────────────────────── timers/promises ─────────────────────────────
// Node's `node:timers/promises`: promise-returning timers. opencode imports
// `setTimeout as sleep` (`shell/shell.ts`, several plugins/commands); pino/avvio
// reach it transitively. AbortSignal cancellation is honoured.

interface TimerPromiseOptions {
  readonly signal?: AbortSignal;
  readonly ref?: boolean;
}

// Each `new AbortError` where Node has it: its stack names the caller next.
const rejected = (error: Error): Promise<never> => new Promise((_, reject) => reject(error));
function setTimeoutPromise<T = void>(
  delay?: number,
  value?: T,
  options: TimerPromiseOptions = {},
): Promise<T> {
  const { signal, ref = true } = options;
  if (signal?.aborted) return rejected(new AbortError(undefined, { cause: signal.reason }));
  return new Promise<T>((resolve, reject) => {
    let onAbort: (() => void) | undefined;
    const handle = setTimeout(() => {
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      resolve(value as T);
    }, delay);
    if (ref === false) (handle as unknown as { unref?: () => void }).unref?.();
    if (signal) {
      onAbort = () => {
        clearTimeout(handle);
        reject(new AbortError(undefined, { cause: signal.reason }));
      };
      signal.addEventListener('abort', onAbort, resistingOnceOptions());
      const abortListener = onAbort;
      onTimerScopeDispose(handle, () => signal.removeEventListener('abort', abortListener));
    }
  });
}

function setImmediatePromise<T = void>(value?: T, options: TimerPromiseOptions = {}): Promise<T> {
  const { signal, ref = true } = options;
  if (signal?.aborted) return rejected(new AbortError(undefined, { cause: signal.reason }));
  return new Promise<T>((resolve, reject) => {
    let onAbort: (() => void) | undefined;
    const handle = setImmediate(() => {
      if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      resolve(value as T);
    });
    if (ref === false) holdLoop(pending(handle), false);
    if (signal) {
      onAbort = () => {
        clearImmediate(handle);
        reject(new AbortError(undefined, { cause: signal.reason }));
      };
      signal.addEventListener('abort', onAbort, resistingOnceOptions());
    }
  });
}

async function* setIntervalPromise<T = void>(
  delay?: number,
  value?: T,
  options: TimerPromiseOptions = {},
): AsyncGenerator<T> {
  // Forward `ref` so `{ref:false}` opts the between-iterations timer out of
  // keepalive (Node parity); `signal` aborts the iterator.
  const { signal, ref } = options;
  while (true) {
    if (signal?.aborted) throw new AbortError(undefined, { cause: signal.reason });
    await setTimeoutPromise(delay, undefined, { signal, ref });
    yield value as T;
  }
}

export const timersPromises = {
  setTimeout: setTimeoutPromise,
  setImmediate: setImmediatePromise,
  setInterval: setIntervalPromise,
  scheduler: {
    wait(delay?: number, options: TimerPromiseOptions = {}): Promise<void> {
      return setTimeoutPromise(delay, undefined, options);
    },
    yield(): Promise<void> {
      return setImmediatePromise(undefined);
    },
  },
};

for (const member of ['setTimeout', 'setImmediate', 'setInterval'] as const) {
  Object.defineProperty(timersPromises[member], 'name', { value: member });
}

const promisifyCustom = Symbol.for('nodejs.util.promisify.custom');
/** Node: `util.promisify(setTimeout)` and `(setImmediate)` are `timers/promises`' own functions. */
function definePromisified(timer: object, member: 'setTimeout' | 'setImmediate'): void {
  Object.defineProperty(timer, promisifyCustom, {
    enumerable: true,
    get: () => timersPromises[member],
  });
}
definePromisified(setTimeout, 'setTimeout');
definePromisified(setImmediate, 'setImmediate');

/** Install setImmediate / clearImmediate + keepalive-wrapped setTimeout/setInterval on globalThis. */
export function installTimerGlobals(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.setImmediate = setImmediate;
  g.clearImmediate = clearImmediate;
  g.setTimeout = setTimeout;
  g.clearTimeout = clearTimeout;
  g.setInterval = setInterval;
  g.clearInterval = clearInterval;
  keepTimers({ ...timers, now, dateNow } as unknown as typeof globalThis);
}

export default timers;
