/**
 * What `@parcel/watcher` (2.2.0 on) loads as its native binding: the four functions its `wrapper.js`
 * calls, over the poll of `fs.watch` (ADR-0707). Events, argument checks and messages are its Linux
 * build's; what a poll cannot tell apart is in compat `incompatible-packages.md`.
 */
import { runInFrame } from '@riftydev/io/internal';
import { VfsError } from '@riftydev/vfs/internal';
import { Buffer } from './buffer.ts';
import { nsOf } from './fs-stats.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { FSWatcher, missed } from './fs-watch.ts';
import { readFileSync, writeFileSync } from './fs.ts';

interface Entry {
  readonly isDir: boolean;
  /** ms, as the store has it. */
  readonly mtime: number;
  readonly size: number | undefined;
  readonly mode: number | undefined;
}
type Tree = ReadonlyMap<string, Entry>;
type Saved = ReadonlyMap<string, { readonly isDir: boolean; readonly ns: bigint }>;
interface WatcherEvent {
  readonly path: string;
  readonly type: 'create' | 'update' | 'delete';
}
type Callback = (error: null, events: WatcherEvent[]) => void;
type Ignored = (path: string) => boolean;

const under = (dir: string): string => (dir === '/' ? dir : `${dir}/`);

/** `null`: not there. No answer (without isolation: the owner is busy) is thrown. */
function answer<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof VfsError) return null;
    throw error;
  }
}

/** `dir` and what is below it, no ignored directory entered; empty: there is no `dir`. */
function readTree(dir: string, ignored: Ignored): Tree {
  const tree = new Map<string, Entry>();
  const add = (path: string): void => {
    const stat = answer(() => syncMirror().lstatSync(path));
    if (!stat) return;
    const isDir = stat.isDirectory || path === dir;
    tree.set(path, { isDir, mtime: stat.mtime ?? 0, size: stat.size, mode: stat.mode });
    if (!isDir) return;
    for (const { name } of answer(() => syncMirror().readdirSync(path)) ?? []) {
      const child = under(path) + name;
      if (!ignored(child)) add(child);
    }
  };
  add(dir);
  return tree;
}

function openTree(dir: string, ignored: Ignored): Tree {
  const root = answer(() => syncMirror().statSync(dir));
  if (!root) throw new Error('Bad file descriptor');
  if (!root.isDirectory) throw new Error('Not a directory');
  return readTree(dir, ignored);
}

/** Sorted by the path's bytes. */
function changes<Old>(
  before: ReadonlyMap<string, Old>,
  now: Tree,
  changed: (old: Old, entry: Entry) => boolean,
): WatcherEvent[] {
  const events: WatcherEvent[] = [];
  for (const [path, entry] of now) {
    const old = before.get(path);
    if (old === undefined) events.push({ path, type: 'create' });
    else if (changed(old, entry)) events.push({ path, type: 'update' });
  }
  for (const path of before.keys()) if (!now.has(path)) events.push({ path, type: 'delete' });
  return events.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
}

/** A directory's times and size follow its entries: no event of its own, as with inotify. */
function touched(old: Entry, entry: Entry): boolean {
  return (
    old.isDir !== entry.isDir ||
    old.mode !== entry.mode ||
    (!entry.isDir && (old.mtime !== entry.mtime || old.size !== entry.size))
  );
}

/** What `subscribe` was asked for, by its function: a function no one has any more keeps none. */
const subscribed = new WeakMap<Callback, Map<string, FSWatcher>>();

function subscribe(dir: string, callback: Callback, { ignored, key }: Options): null {
  const mine = subscribed.get(callback) ?? new Map<string, FSWatcher>();
  if (mine.has(key)) return null;
  let tree = openTree(dir, ignored);
  if (syncMirror().lstatSync(dir).isSymbolicLink)
    throw new Error(`inotify_add_watch on '${dir}' failed: Not a directory`);
  // The binding calls back outside of every async context.
  const watcher = runInFrame(null, () => new FSWatcher(), undefined, []) as FSWatcher;
  watcher.on('change', (events) => callback(null, events as WatcherEvent[]));
  const take = (): [WatcherEvent[]][] => {
    // The directory gone, its watch is: one made in its place is another. Ignored, all of it is.
    if (!tree.has(dir) || ignored(dir)) return [];
    try {
      const now = readTree(dir, ignored);
      const events = changes(tree, now, touched);
      tree = now;
      return events.length === 0 ? [] : [[events]];
    } catch (error) {
      missed(error);
      return [];
    }
  };
  watcher._start({ take }, 250);
  subscribed.set(callback, mine.set(key, watcher));
  return null;
}

function unsubscribe(_dir: string, callback: Callback, { key }: Options): null {
  const mine = subscribed.get(callback);
  mine?.get(key)?.close();
  mine?.delete(key);
  return null;
}

/** `strerror`: Node's own texts are other ones. */
const STRERROR: Readonly<Record<string, string>> = {
  EACCES: 'Permission denied',
  EISDIR: 'Is a directory',
  ENOENT: 'No such file or directory',
  ENOTDIR: 'Not a directory',
};
function snapshotFile<T>(use: () => T): T {
  try {
    return use();
  } catch (error) {
    const { code = '', message } = error as NodeJS.ErrnoException;
    throw new Error(`Unable to open snapshot file: ${STRERROR[code] ?? message}`);
  }
}

/** `<count>\n`, then of each entry `<bytes of its path><path><mtime in ns> <1: a directory>\n`. */
function writeSnapshot(dir: string, file: string, { ignored }: Options): null {
  const tree = openTree(dir, ignored);
  let text = `${tree.size}\n`;
  for (const [path, { isDir, mtime }] of tree)
    text += `${Buffer.byteLength(path)}${path}${nsOf(mtime)} ${isDir ? 1 : 0}\n`;
  snapshotFile(() => writeFileSync(file, text));
  return null;
}

function readSnapshot(file: string): Saved {
  const bytes = Buffer.from(snapshotFile(() => readFileSync(file)) as Uint8Array);
  const saved = new Map<string, { isDir: boolean; ns: bigint }>();
  let at = bytes.indexOf('\n') + 1;
  while (at > 0 && at < bytes.length) {
    const length = /^\d+/.exec(bytes.toString('latin1', at, at + 20))?.[0];
    if (length === undefined) break;
    const path = at + length.length;
    const end = path + Number(length);
    const line = bytes.indexOf('\n', end);
    const rest = /^(\d+) ([01])$/.exec(bytes.toString('latin1', end, line));
    if (!rest) break;
    saved.set(bytes.toString('utf8', path, end), {
      ns: BigInt(rest[1] as string),
      isDir: rest[2] === '1',
    });
    at = line + 1;
  }
  return saved;
}

function getEventsSince(dir: string, file: string, { ignored }: Options): WatcherEvent[] {
  const saved = readSnapshot(file);
  return changes(
    saved,
    openTree(dir, ignored),
    (old, entry) => !old.isDir && !entry.isDir && old.ns !== nsOf(entry.mtime),
  );
}

interface Options {
  readonly ignored: Ignored;
  /** Equal for a `subscribe` and its `unsubscribe`. */
  readonly key: string;
}

/** `wrapper.js` makes both lists of `ignore`; a glob is a regular expression of the whole relative path. */
function optionsOf(dir: string, options: object): Options {
  const strings = (name: string): string[] => {
    const value = (options as Record<string, unknown>)[name];
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string').sort() : [];
  };
  const paths = strings('ignorePaths');
  const globs = strings('ignoreGlobs');
  const patterns = globs.map((glob) => new RegExp(`^(?:${glob})$`));
  const base = under(dir);
  return {
    ignored: (path) =>
      paths.some((ignored) => path === ignored || path.startsWith(`${ignored}/`)) ||
      (path.startsWith(base) && patterns.some((glob) => glob.test(path.slice(base.length)))),
    key: JSON.stringify([dir, paths, globs]),
  };
}

/** The arguments are refused in the call, the work's failure by the promise. */
function method<Second>(
  second: 'string' | 'function',
  work: (dir: string, second: Second, options: Options) => unknown,
): (...args: unknown[]) => Promise<unknown> {
  return (...args) => {
    const [dir, given, options = {}] = args;
    if (typeof dir !== 'string') throw new TypeError('Expected a string');
    // biome-ignore lint/suspicious/useValidTypeof: one of the two literals of `second`.
    if (typeof given !== second) throw new TypeError(`Expected a ${second}`);
    if (args.length > 2 && !isObject(args[2])) throw new TypeError('Expected an object');
    const asked = optionsOf(dir, options as object);
    return new Promise((resolve) => resolve(work(dir, given as Second, asked)));
  };
}

const isObject = (value: unknown): boolean =>
  typeof value === 'function' || (typeof value === 'object' && value !== null);

export const parcelWatcher = {
  writeSnapshot: method('string', writeSnapshot),
  getEventsSince: method('string', getEventsSince),
  subscribe: method('function', subscribe),
  unsubscribe: method('function', unsubscribe),
};
