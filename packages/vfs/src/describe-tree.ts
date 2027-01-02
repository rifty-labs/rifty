/**
 * Primordial-isolated tree traversal for {@link MemoryFsSync.describe} and
 * {@link LayeredFsSync} (ADR-0567, ADR-0572, ADR-0626). Every builtin constructor,
 * prototype method, and getter used during sandbox end-state capture is captured at
 * module load, every VFS node is brand-checked and read through own data / private
 * slots, every emitted record is a fast-mode null-prototype instance, and directory
 * walks guard against cycles.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`.
 */
import {
  type StatMetadata,
  cloneStatMetadata,
  createStatMetadata,
  isStatMetadata,
} from './stat-metadata.ts';
import {
  DirNode,
  FileNode,
  LinkNode,
  type Node,
  VFS_P,
  isDirNode,
  isFileNode,
  isLinkNode,
  ownData,
  place,
  readFileNodeBytes,
  readFileNodeBytesForExport,
} from './vfs-nodes.ts';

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
  readonly inos?: Map<string, number>;
}

/** Fast-mode null-prototype records (no `Object.prototype`, no V8 dictionary mode). */
class TimesRecord implements DescribedTimes {
  constructor(
    readonly mtimeMs: number,
    readonly atimeMs: number,
    readonly ctimeMs: number,
    readonly birthtimeMs: number,
  ) {}
}
VFS_P.ObjectSetPrototypeOf(TimesRecord.prototype, null);
VFS_P.ObjectFreeze(TimesRecord.prototype);

class MemoryDirRecord {
  readonly kind = 'dir' as const;
  constructor(
    readonly path: string,
    readonly times: DescribedTimes,
    readonly mode: number,
    readonly names: readonly string[],
  ) {}
}
VFS_P.ObjectSetPrototypeOf(MemoryDirRecord.prototype, null);
VFS_P.ObjectFreeze(MemoryDirRecord.prototype);

class LayeredDirRecord {
  readonly kind = 'dir' as const;
  constructor(
    readonly path: string,
    readonly times: DescribedTimes,
    readonly mode: number,
  ) {}
}
VFS_P.ObjectSetPrototypeOf(LayeredDirRecord.prototype, null);
VFS_P.ObjectFreeze(LayeredDirRecord.prototype);

class FileRecord {
  readonly kind = 'file' as const;
  constructor(
    readonly path: string,
    readonly times: DescribedTimes,
    readonly mode: number,
    readonly bytes: Uint8Array,
  ) {}
}
VFS_P.ObjectSetPrototypeOf(FileRecord.prototype, null);
VFS_P.ObjectFreeze(FileRecord.prototype);

class LinkRecord {
  readonly kind = 'link' as const;
  constructor(
    readonly path: string,
    readonly times: DescribedTimes,
    readonly target: string,
  ) {}
}
VFS_P.ObjectSetPrototypeOf(LinkRecord.prototype, null);
VFS_P.ObjectFreeze(LinkRecord.prototype);

class RowRecord implements LayeredRow {
  constructor(
    readonly kind: 'lazy' | 'ref',
    readonly path: string,
    readonly origin: string,
    readonly times: DescribedTimes,
  ) {}
}
VFS_P.ObjectSetPrototypeOf(RowRecord.prototype, null);
VFS_P.ObjectFreeze(RowRecord.prototype);

const cmpCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const join = (dir: string, name: string): string => (dir === '/' ? `/${name}` : `${dir}/${name}`);

function readOwnNumber(obj: object, key: string): number {
  const v = ownData(obj, key);
  if (typeof v !== 'number') throw new VFS_P.TypeError(`corrupt VFS field: ${key}`);
  return v;
}

function readOwnString(obj: object, key: string): string {
  const v = ownData(obj, key);
  if (typeof v !== 'string') throw new VFS_P.TypeError(`corrupt VFS field: ${key}`);
  return v;
}

function readMeta(n: Node): StatMetadata {
  const m = ownData(n, 'metadata');
  if (!isStatMetadata(m)) throw new VFS_P.TypeError('corrupt VFS metadata');
  return m;
}

function nodeTimes(n: Node): DescribedTimes {
  const m = readMeta(n);
  return new TimesRecord(
    readOwnNumber(n, 'mtime'),
    readOwnNumber(n, 'atime'),
    readOwnNumber(m, 'ctime'),
    readOwnNumber(m, 'birthtime'),
  );
}

function hasTimes(n: Node, e: LayeredTemplateEntry): boolean {
  const m = readMeta(n);
  if (
    readOwnNumber(n, 'mtime') !== e.mtimeMs ||
    readOwnNumber(n, 'atime') !== e.atimeMs ||
    readOwnNumber(m, 'ctime') !== e.ctimeMs ||
    readOwnNumber(m, 'birthtime') !== e.birthtimeMs
  )
    return false;
  if (isLinkNode(n)) return readOwnString(n, 'target') === e.link;
  return readOwnNumber(n, 'mode') === e.mode;
}

function assertBrandedNode(n: unknown): Node {
  if (isFileNode(n) || isDirNode(n) || isLinkNode(n)) return n;
  throw new VFS_P.TypeError('unbranded VFS node');
}

function readDirChildren(dir: DirNode): Map<string, Node> {
  const children = ownData(dir, 'children');
  if (children === null || typeof children !== 'object')
    throw new VFS_P.TypeError('corrupt VFS dir children');
  return children as Map<string, Node>;
}

/** Sorted child names of `dir`, validating string names before sorting without touching `Array.prototype`. */
function sortedChildNames(dir: DirNode, restoreProto: boolean): readonly string[] {
  const children = readDirChildren(dir);
  if (VFS_P.mapSize(children) === 0) return VFS_P.emptyNames;
  const names = new VFS_P.NullArray<string>();
  let len = 0;
  VFS_P.mapForEach(children, (_child, name) => {
    if (
      typeof name !== 'string' ||
      name === '' ||
      name === '.' ||
      name === '..' ||
      VFS_P.strIndexOf(name, '/') !== -1
    ) {
      throw new VFS_P.TypeError('entry name must be a valid single path segment');
    }
    names[len++] = name;
  });
  VFS_P.arraySort(names, cmpCodeUnits);
  // Every index 0..len-1 is an own data property; restoring Array.prototype keeps `toEqual` parity.
  if (restoreProto) VFS_P.ObjectSetPrototypeOf(names, VFS_P.ArrayPrototype);
  return names;
}

/**
 * Every entry of `root`, `/` first, a directory before its children, siblings in code-unit order.
 * Reaches each node from its parent with zero live-intrinsic lookups and cycle protection.
 */
export function describeMemoryTree(
  root: DirNode,
  visit: (node: MemoryDescribedNode, depth: number) => void,
): void {
  if (!isDirNode(root)) throw new VFS_P.TypeError('unbranded VFS root');
  const visited = new VFS_P.Set<DirNode>();
  const paths = new VFS_P.NullArray<string>();
  const nodes = new VFS_P.NullArray<Node>();
  const depths = new VFS_P.NullArray<number>();
  let top = 0;
  paths[top] = '/';
  nodes[top] = root;
  depths[top] = 0;
  top++;
  while (top > 0) {
    top--;
    const path = paths[top] as string;
    const n = assertBrandedNode(nodes[top]);
    const depth = depths[top] as number;
    const times = nodeTimes(n);
    if (isFileNode(n)) {
      visit(
        new FileRecord(path, times, readOwnNumber(n, 'mode'), readFileNodeBytesForExport(n)),
        depth,
      );
      continue;
    }
    if (isLinkNode(n)) {
      visit(new LinkRecord(path, times, readOwnString(n, 'target')), depth);
      continue;
    }
    if (VFS_P.setHas(visited, n)) throw new VFS_P.TypeError('VFS directory cycle');
    VFS_P.setAdd(visited, n);
    const children = readDirChildren(n);
    const names = sortedChildNames(n, true);
    visit(new MemoryDirRecord(path, times, readOwnNumber(n, 'mode'), names), depth);
    const prefix = path === '/' ? '/' : `${path}/`;
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i] as string;
      paths[top] = prefix + name;
      nodes[top] = VFS_P.mapGet(children, name) as Node;
      depths[top] = depth + 1;
      top++;
    }
  }
}

/** Build the upper node representing template entry `e` at `lowerPath`. */
export function makeTemplateNode(
  lowerPath: string,
  e: LayeredTemplateEntry,
  state: Pick<LayeredTreeState, 'bytes' | 'origin' | 'lazy' | 'inos'>,
): Node {
  const cachedIno =
    state.inos !== undefined && lowerPath.length <= 16_383
      ? VFS_P.mapGet(state.inos, lowerPath)
      : undefined;
  const ino = cachedIno ?? createStatMetadata(0).ino;
  const ownMeta = cloneStatMetadata(ino, e.birthtimeMs, e.ctimeMs);
  if (e.link !== undefined) {
    return new LinkNode(e.link, e.mtimeMs, e.atimeMs, ownMeta);
  }
  if (!e.dir) {
    VFS_P.weakMapSet(state.bytes, e.bytes, lowerPath);
    return new FileNode(e.bytes, e.mtimeMs, e.atimeMs, ownMeta, e.mode);
  }
  const dir = new DirNode(e.mtimeMs, e.atimeMs, ownMeta, e.mode);
  VFS_P.weakMapSet(state.origin, dir, lowerPath);
  VFS_P.weakSetAdd(state.lazy, dir);
  return dir;
}

/** Materialize `dir`'s lazy children from the template index, keeping `dir`'s own times. */
export function materializeLayeredDir(dir: DirNode, state: LayeredTreeState): void {
  if (!VFS_P.weakSetDelete(state.lazy, dir)) return;
  const low = VFS_P.weakMapGet(state.origin, dir) as string;
  const kids = state.lower.children(low);
  for (let i = 0; i < kids.length; i++) {
    const name = kids[i] as string;
    const path = join(low, name);
    place(dir, name, makeTemplateNode(path, state.lower.get(path) as LayeredTemplateEntry, state));
  }
}

function untouchedFile(n: Node, state: LayeredTreeState): string | undefined {
  if (!isFileNode(n)) return undefined;
  const o = VFS_P.weakMapGet(state.bytes, readFileNodeBytes(n));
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
  const o = VFS_P.weakMapGet(state.origin, n);
  return o === undefined || o === '/' || VFS_P.weakSetHas(state.dirty, n)
    ? VFS_P.mapGet(judged, n)
    : o;
}

function isOrigin(
  n: DirNode,
  o: string,
  judged: Map<DirNode, string>,
  state: LayeredTreeState,
): boolean {
  const entry = state.lower.get(o);
  if (entry === undefined || !hasTimes(n, entry)) return false;
  if (VFS_P.weakSetHas(state.lazy, n)) return true;
  const names = state.lower.children(o);
  const children = readDirChildren(n);
  if (names.length !== VFS_P.mapSize(children)) return false;
  for (let i = 0; i < names.length; i++) {
    const name = names[i] as string;
    const c = VFS_P.mapGet(children, name);
    if (c === undefined) return false;
    assertBrandedNode(c);
    const path = join(o, name);
    if (isLinkNode(c)) {
      const e = state.lower.get(path);
      if (e === undefined || e.link === undefined || !hasTimes(c, e)) return false;
      continue;
    }
    const own = isDirNode(c) ? untouchedLayeredDir(c, judged, state) : untouchedFile(c, state);
    if (own !== path) return false;
  }
  return true;
}

/** Of the dirty directories the ones still their origin, children before parents (no recursion). */
export function judgeLayered(state: LayeredTreeState): Map<DirNode, string> {
  if (!isDirNode(state.root)) throw new VFS_P.TypeError('unbranded VFS root');
  const judged = new VFS_P.Map<DirNode, string>();
  const visited = new VFS_P.Set<DirNode>();
  const dirs = new VFS_P.NullArray<DirNode>();
  let len = 0;
  dirs[len++] = state.root;
  VFS_P.setAdd(visited, state.root);
  // Grows as it is walked: parents first; a clean template directory is not entered.
  for (let idx = 0; idx < len; idx++) {
    const n = dirs[idx] as DirNode;
    const children = readDirChildren(n);
    VFS_P.mapForEach(children, (c) => {
      assertBrandedNode(c);
      if (isDirNode(c)) {
        if (VFS_P.setHas(visited, c)) throw new VFS_P.TypeError('VFS directory cycle');
        VFS_P.setAdd(visited, c);
        if (VFS_P.weakSetHas(state.dirty, c) || !VFS_P.weakMapHas(state.origin, c)) {
          dirs[len++] = c;
        }
      }
    });
  }
  for (let i = len - 1; i > 0; i--) {
    const n = dirs[i] as DirNode;
    const o = VFS_P.weakMapGet(state.origin, n);
    if (o !== undefined && isOrigin(n, o, judged, state)) VFS_P.mapSet(judged, n, o);
  }
  return judged;
}

/**
 * The layered state, pre-order, siblings by code unit; `visit` gets each explicit node or row.
 * Zero live-intrinsic lookups, brand-checked nodes, and cycle protection.
 */
export function describeLayeredTree(
  state: LayeredTreeState,
  visit: (node: LayeredDescribedNode, depth: number) => void,
): void {
  const judged = judgeLayered(state);
  const visited = new VFS_P.Set<DirNode>();
  const named = new VFS_P.Set<string>();
  const paths = new VFS_P.NullArray<string>();
  const nodes = new VFS_P.NullArray<Node>();
  const depths = new VFS_P.NullArray<number>();
  let top = 0;
  paths[top] = '/';
  nodes[top] = state.root;
  depths[top] = 0;
  top++;
  while (top > 0) {
    top--;
    const path = paths[top] as string;
    const n = assertBrandedNode(nodes[top]);
    const depth = depths[top] as number;
    if (isFileNode(n)) {
      const times = nodeTimes(n);
      const o = untouchedFile(n, state);
      if (o !== undefined && !VFS_P.setHas(named, o)) {
        VFS_P.setAdd(named, o);
        visit(new RowRecord('ref', path, o, times), depth);
      } else {
        visit(
          new FileRecord(path, times, readOwnNumber(n, 'mode'), readFileNodeBytesForExport(n)),
          depth,
        );
      }
      continue;
    }
    if (isLinkNode(n)) {
      visit(new LinkRecord(path, nodeTimes(n), readOwnString(n, 'target')), depth);
      continue;
    }
    if (VFS_P.setHas(visited, n)) throw new VFS_P.TypeError('VFS directory cycle');
    VFS_P.setAdd(visited, n);
    const o = untouchedLayeredDir(n, judged, state);
    if (o !== undefined) {
      visit(new RowRecord('lazy', path, o, nodeTimes(n)), depth);
      continue;
    }
    materializeLayeredDir(n, state);
    visit(new LayeredDirRecord(path, nodeTimes(n), readOwnNumber(n, 'mode')), depth);
    const children = readDirChildren(n);
    const names = sortedChildNames(n, false);
    for (let i = names.length - 1; i >= 0; i--) {
      const name = names[i] as string;
      paths[top] = join(path, name);
      nodes[top] = VFS_P.mapGet(children, name) as Node;
      depths[top] = depth + 1;
      top++;
    }
  }
}
