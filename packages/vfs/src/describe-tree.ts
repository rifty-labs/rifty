/**
 * Primordial-isolated tree traversal for {@link MemoryFsSync.describe} and
 * {@link LayeredFsSync} (ADR-0567, ADR-0572). Every builtin constructor,
 * prototype method and getter used during sandbox end-state capture is
 * captured at module load so guest code replacing intrinsics or installing
 * prototype accessors cannot observe, alter or hang capture.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`.
 */
import { type DirNode, FileNode, type Node } from './memory-backend.ts';
import { createStatMetadata } from './stat-metadata.ts';

export interface DescribedTimes {
  readonly mtimeMs: number;
  readonly atimeMs: number;
  readonly ctimeMs: number;
  readonly birthtimeMs: number;
}

/** One template entry as {@link LayeredFsSync} reads it. */
export interface LayeredTemplateEntry extends DescribedTimes {
  readonly dir: boolean;
  readonly bytes: Uint8Array;
  readonly mode: number;
  readonly link?: string;
}

/** An immutable template index; `children` sorted by code unit. */
export interface LayeredTemplateIndex {
  get(path: string): LayeredTemplateEntry | undefined;
  children(path: string): readonly string[];
}

export type MemoryDescribedNode =
  | {
      readonly kind: 'dir';
      readonly path: string;
      readonly times: DescribedTimes;
      readonly mode: number;
      readonly names: readonly string[];
    }
  | {
      readonly kind: 'file';
      readonly path: string;
      readonly times: DescribedTimes;
      readonly mode: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'link';
      readonly path: string;
      readonly times: DescribedTimes;
      readonly target: string;
    };

export interface LayeredRow {
  readonly kind: 'lazy' | 'ref';
  readonly path: string;
  readonly origin: string;
  readonly times: DescribedTimes;
}

export type LayeredDescribedNode =
  | {
      readonly kind: 'dir';
      readonly path: string;
      readonly times: DescribedTimes;
      readonly mode: number;
    }
  | {
      readonly kind: 'file';
      readonly path: string;
      readonly times: DescribedTimes;
      readonly mode: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'link';
      readonly path: string;
      readonly times: DescribedTimes;
      readonly target: string;
    }
  | LayeredRow;

/** Internal state of a {@link LayeredFsSync}, handed in by private methods only. */
export interface LayeredTreeState {
  readonly root: DirNode;
  readonly lower: LayeredTemplateIndex;
  readonly origin: WeakMap<DirNode, string>;
  readonly lazy: WeakSet<DirNode>;
  readonly dirty: WeakSet<DirNode>;
  readonly bytes: WeakMap<Uint8Array, string>;
}

function capturePrimordials() {
  const {
    Array: NativeArray,
    Map: NativeMap,
    Set: NativeSet,
    Object: { getOwnPropertyDescriptor, setPrototypeOf },
  } = globalThis;
  const ArrayPrototype = NativeArray.prototype;
  const call = Function.prototype.call;
  const bind = Function.prototype.bind;
  const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
    bind.call(call, fn) as (self: T, ...args: A) => R;
  const mapSizeDesc = getOwnPropertyDescriptor(NativeMap.prototype, 'size');
  return {
    Array: NativeArray,
    ArrayPrototype,
    Map: NativeMap,
    Set: NativeSet,
    setProto: setPrototypeOf,
    arraySort: uncurry(
      ArrayPrototype.sort as (this: string[], cmp: (a: string, b: string) => number) => string[],
    ),
    mapGet: uncurry(NativeMap.prototype.get) as <K, V>(m: Map<K, V>, k: K) => V | undefined,
    mapSet: uncurry(NativeMap.prototype.set) as <K, V>(m: Map<K, V>, k: K, v: V) => Map<K, V>,
    mapForEach: uncurry(NativeMap.prototype.forEach) as <K, V>(
      m: Map<K, V>,
      cb: (value: V, key: K) => void,
    ) => void,
    mapSize: uncurry(mapSizeDesc?.get as (this: Map<unknown, unknown>) => number),
    setHas: uncurry(NativeSet.prototype.has) as <T>(s: Set<T>, v: T) => boolean,
    setAdd: uncurry(NativeSet.prototype.add) as <T>(s: Set<T>, v: T) => Set<T>,
    weakMapGet: uncurry(WeakMap.prototype.get) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
    ) => V | undefined,
    weakMapHas: uncurry(WeakMap.prototype.has) as <K extends object>(
      m: WeakMap<K, unknown>,
      k: K,
    ) => boolean,
    weakMapSet: uncurry(WeakMap.prototype.set) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
      v: V,
    ) => WeakMap<K, V>,
    weakSetHas: uncurry(WeakSet.prototype.has) as <K extends object>(
      s: WeakSet<K>,
      k: K,
    ) => boolean,
    weakSetAdd: uncurry(WeakSet.prototype.add) as <K extends object>(
      s: WeakSet<K>,
      k: K,
    ) => WeakSet<K>,
    weakSetDelete: uncurry(WeakSet.prototype.delete) as <K extends object>(
      s: WeakSet<K>,
      k: K,
    ) => boolean,
  };
}
const P = capturePrimordials();

const cmpCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function newNullArray<T>(): T[] {
  const out = new P.Array<T>();
  P.setProto(out, null);
  return out;
}

const join = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`);

const nodeTimes = (n: Node): DescribedTimes => ({
  mtimeMs: n.mtime,
  atimeMs: n.atime,
  ctimeMs: n.metadata.ctime,
  birthtimeMs: n.metadata.birthtime,
});

const hasTimes = (n: Node, e: LayeredTemplateEntry): boolean =>
  n.mtime === e.mtimeMs &&
  n.atime === e.atimeMs &&
  n.metadata.ctime === e.ctimeMs &&
  n.metadata.birthtime === e.birthtimeMs &&
  (n.kind === 'link' ? n.target === e.link : n.mode === e.mode);

/** Sorted child names of `dir`, built and sorted without touching `Array.prototype`. */
function sortedChildNames(dir: DirNode, restoreProto: boolean): string[] {
  const names = newNullArray<string>();
  let len = 0;
  P.mapForEach(dir.children, (_child, name) => {
    names[len++] = name;
  });
  P.arraySort(names, cmpCodeUnits);
  // Every index 0..len-1 is an own data property; restoring Array.prototype keeps `toEqual` parity.
  if (restoreProto) P.setProto(names, P.ArrayPrototype);
  return names;
}

/**
 * Every entry of `root`, `/` first, a directory before its children, siblings in code-unit order.
 * Reaches each node from its parent with zero live-intrinsic lookups.
 */
export function describeMemoryTree(
  root: DirNode,
  visit: (node: MemoryDescribedNode, depth: number) => void,
): void {
  const paths = newNullArray<string>();
  const nodes = newNullArray<Node>();
  const depths = newNullArray<number>();
  let top = 0;
  paths[top] = '/';
  nodes[top] = root;
  depths[top] = 0;
  top++;
  while (top > 0) {
    top--;
    const path = paths[top] as string;
    const n = nodes[top] as Node;
    const depth = depths[top] as number;
    const times = nodeTimes(n);
    if (n.kind === 'file') {
      visit({ kind: 'file', path, times, mode: n.mode, bytes: n.data }, depth);
      continue;
    }
    if (n.kind === 'link') {
      visit({ kind: 'link', path, times, target: n.target }, depth);
      continue;
    }
    const names = sortedChildNames(n, true);
    visit({ kind: 'dir', path, times, mode: n.mode, names }, depth);
    const prefix = path === '/' ? '/' : `${path}/`;
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i] as string;
      paths[top] = prefix + name;
      nodes[top] = P.mapGet(n.children, name) as Node;
      depths[top] = depth + 1;
      top++;
    }
  }
}

/** Build the upper node representing template entry `e` at `lowerPath`. */
export function makeTemplateNode(
  lowerPath: string,
  e: LayeredTemplateEntry,
  state: Pick<LayeredTreeState, 'bytes' | 'origin' | 'lazy'>,
): Node {
  const metadata = createStatMetadata(0);
  const ownMeta = { ino: metadata.ino, birthtime: e.birthtimeMs, ctime: e.ctimeMs };
  if (e.link !== undefined) {
    return {
      kind: 'link',
      target: e.link,
      mtime: e.mtimeMs,
      atime: e.atimeMs,
      metadata: ownMeta,
    };
  }
  if (!e.dir) {
    P.weakMapSet(state.bytes, e.bytes, lowerPath);
    return new FileNode(e.bytes, e.mtimeMs, e.atimeMs, ownMeta, e.mode);
  }
  const dir: DirNode = {
    kind: 'dir',
    children: new P.Map<string, Node>(),
    sortedDirents: null,
    mode: e.mode,
    mtime: e.mtimeMs,
    atime: e.atimeMs,
    metadata: ownMeta,
  };
  P.weakMapSet(state.origin, dir, lowerPath);
  P.weakSetAdd(state.lazy, dir);
  return dir;
}

/** Materialize `dir`'s lazy children from the template index, keeping `dir`'s own times. */
export function materializeLayeredDir(dir: DirNode, state: LayeredTreeState): void {
  if (!P.weakSetDelete(state.lazy, dir)) return;
  const low = P.weakMapGet(state.origin, dir) as string;
  const kids = state.lower.children(low);
  for (let i = 0; i < kids.length; i++) {
    const name = kids[i] as string;
    const path = join(low, name);
    P.mapSet(
      dir.children,
      name,
      makeTemplateNode(path, state.lower.get(path) as LayeredTemplateEntry, state),
    );
  }
  dir.sortedDirents = null;
}

function untouchedFile(n: Node, state: LayeredTreeState): string | undefined {
  if (n.kind !== 'file') return undefined;
  const o = P.weakMapGet(state.bytes, n.data);
  if (o === undefined) return undefined;
  const e = state.lower.get(o);
  return e !== undefined && hasTimes(n, e) ? o : undefined;
}

/** The template directory `n` still is, whole: clean, or judged so in `judged`. */
export function untouchedLayeredDir(
  n: DirNode,
  judged: Map<DirNode, string>,
  state: LayeredTreeState,
): string | undefined {
  const o = P.weakMapGet(state.origin, n);
  return o === undefined || o === '/' || P.weakSetHas(state.dirty, n) ? P.mapGet(judged, n) : o;
}

function isOrigin(
  n: DirNode,
  o: string,
  judged: Map<DirNode, string>,
  state: LayeredTreeState,
): boolean {
  const entry = state.lower.get(o);
  if (entry === undefined || !hasTimes(n, entry)) return false;
  if (P.weakSetHas(state.lazy, n)) return true;
  const names = state.lower.children(o);
  if (names.length !== P.mapSize(n.children)) return false;
  for (let i = 0; i < names.length; i++) {
    const name = names[i] as string;
    const c = P.mapGet(n.children, name);
    if (c === undefined) return false;
    const path = join(o, name);
    if (c.kind === 'link') {
      const e = state.lower.get(path);
      if (e === undefined || e.link === undefined || !hasTimes(c, e)) return false;
      continue;
    }
    const own = c.kind === 'dir' ? untouchedLayeredDir(c, judged, state) : untouchedFile(c, state);
    if (own !== path) return false;
  }
  return true;
}

/** Of the dirty directories the ones still their origin, children before parents (no recursion). */
export function judgeLayered(state: LayeredTreeState): Map<DirNode, string> {
  const judged = new P.Map<DirNode, string>();
  const dirs = newNullArray<DirNode>();
  let len = 0;
  dirs[len++] = state.root;
  // Grows as it is walked: parents first; a clean template directory is not entered.
  for (let idx = 0; idx < len; idx++) {
    const n = dirs[idx] as DirNode;
    P.mapForEach(n.children, (c) => {
      if (c.kind === 'dir' && (P.weakSetHas(state.dirty, c) || !P.weakMapHas(state.origin, c))) {
        dirs[len++] = c;
      }
    });
  }
  for (let i = len - 1; i > 0; i--) {
    const n = dirs[i] as DirNode;
    const o = P.weakMapGet(state.origin, n);
    if (o !== undefined && isOrigin(n, o, judged, state)) P.mapSet(judged, n, o);
  }
  return judged;
}

/**
 * The layered state, pre-order, siblings by code unit; `visit` gets each explicit node or row.
 * Zero live-intrinsic lookups so sandbox end-state capture is unreachable by guest code.
 */
export function describeLayeredTree(
  state: LayeredTreeState,
  visit: (node: LayeredDescribedNode, depth: number) => void,
): void {
  const judged = judgeLayered(state);
  const named = new P.Set<string>();
  const paths = newNullArray<string>();
  const nodes = newNullArray<Node>();
  const depths = newNullArray<number>();
  let top = 0;
  paths[top] = '/';
  nodes[top] = state.root;
  depths[top] = 0;
  top++;
  while (top > 0) {
    top--;
    const path = paths[top] as string;
    const n = nodes[top] as Node;
    const depth = depths[top] as number;
    if (n.kind === 'file') {
      const times = nodeTimes(n);
      const o = untouchedFile(n, state);
      if (o !== undefined && !P.setHas(named, o)) {
        P.setAdd(named, o);
        visit({ kind: 'ref', path, origin: o, times }, depth);
      } else {
        visit({ kind: 'file', path, times, mode: n.mode, bytes: n.data }, depth);
      }
      continue;
    }
    if (n.kind === 'link') {
      visit({ kind: 'link', path, times: nodeTimes(n), target: n.target }, depth);
      continue;
    }
    const o = untouchedLayeredDir(n, judged, state);
    if (o !== undefined) {
      visit({ kind: 'lazy', path, origin: o, times: nodeTimes(n) }, depth);
      continue;
    }
    materializeLayeredDir(n, state);
    visit({ kind: 'dir', path, times: nodeTimes(n), mode: n.mode }, depth);
    const names = sortedChildNames(n, false);
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i] as string;
      paths[top] = join(path, name);
      nodes[top] = P.mapGet(n.children, name) as Node;
      depths[top] = depth + 1;
      top++;
    }
  }
}
