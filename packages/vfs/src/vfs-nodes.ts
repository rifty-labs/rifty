/**
 * Primordial-isolated VFS node classes and collection helpers shared by
 * {@link MemoryBackend}, {@link LayeredFsSync}, and {@link describeMemoryTree} /
 * {@link describeLayeredTree} (ADR-0626).
 *
 * Every builtin constructor, method, and internal-slot getter is captured at load
 * so guest prototype/global mutations never leak internal Maps/WeakMaps/WeakSets
 * or intercept node properties. Every node class is private-field-branded and
 * has a frozen `null` prototype (fast V8 HiddenClass without `Object.prototype`).
 *
 * Checked statically by `tools/checks/primordials-only.mjs`.
 */
import { PERMISSION_BITS, type StatMetadata } from './stat-metadata.ts';

export type VfsDirentRecord = {
  readonly name: string;
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
};

function capturePrimordials() {
  const {
    Array: NativeArray,
    Date: { now: DateNow },
    Map: NativeMap,
    Math: { max: MathMax, min: MathMin },
    Number: { isSafeInteger: NumberIsSafeInteger },
    Object: {
      freeze: ObjectFreeze,
      getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor,
      getPrototypeOf: ObjectGetPrototypeOf,
      hasOwn: ObjectHasOwn,
      setPrototypeOf: ObjectSetPrototypeOf,
    },
    Set: NativeSet,
    Symbol: NativeSymbol,
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    WeakMap: NativeWeakMap,
    WeakRef: NativeWeakRef,
    WeakSet: NativeWeakSet,
  } = globalThis;
  const ArrayPrototype = NativeArray.prototype;
  const call = Function.prototype.call;
  const bind = Function.prototype.bind;
  const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
    bind.call(call, fn) as (self: T, ...args: A) => R;
  const TypedArrayPrototype = ObjectGetPrototypeOf(NativeUint8Array.prototype) as object;
  const taSlot = <R>(key: PropertyKey) =>
    uncurry(ObjectGetOwnPropertyDescriptor(TypedArrayPrototype, key)?.get as (this: unknown) => R);
  const mapSizeDesc = ObjectGetOwnPropertyDescriptor(NativeMap.prototype, 'size');
  class NullArray<T> extends NativeArray<T> {}
  ObjectSetPrototypeOf(NullArray.prototype, null);
  ObjectFreeze(NullArray.prototype);
  const emptyNames = ObjectFreeze(new NativeArray<string>()) as readonly string[];
  return {
    Array: NativeArray,
    ArrayPrototype,
    DateNow,
    Map: NativeMap,
    MathMax,
    MathMin,
    NullArray,
    NumberIsSafeInteger,
    ObjectFreeze,
    ObjectGetOwnPropertyDescriptor,
    ObjectHasOwn,
    ObjectSetPrototypeOf,
    Set: NativeSet,
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    WeakMap: NativeWeakMap,
    WeakRef: NativeWeakRef,
    WeakSet: NativeWeakSet,
    arraySort: uncurry(
      ArrayPrototype.sort as (this: string[], cmp: (a: string, b: string) => number) => string[],
    ),
    emptyNames,
    mapClear: uncurry(NativeMap.prototype.clear) as (m: Map<unknown, unknown>) => void,
    mapDelete: uncurry(NativeMap.prototype.delete) as <K>(m: Map<K, unknown>, k: K) => boolean,
    mapForEach: uncurry(NativeMap.prototype.forEach) as <K, V>(
      m: Map<K, V>,
      cb: (value: V, key: K) => void,
    ) => void,
    mapGet: uncurry(NativeMap.prototype.get) as <K, V>(m: Map<K, V>, k: K) => V | undefined,
    mapHas: uncurry(NativeMap.prototype.has) as <K>(m: Map<K, unknown>, k: K) => boolean,
    mapSet: uncurry(NativeMap.prototype.set) as <K, V>(m: Map<K, V>, k: K, v: V) => Map<K, V>,
    mapSize: uncurry(mapSizeDesc?.get as (this: Map<unknown, unknown>) => number),
    setAdd: uncurry(NativeSet.prototype.add) as <T>(s: Set<T>, v: T) => Set<T>,
    setDelete: uncurry(NativeSet.prototype.delete) as <T>(s: Set<T>, v: T) => boolean,
    setForEach: uncurry(NativeSet.prototype.forEach) as <T>(
      s: Set<T>,
      cb: (value: T) => void,
    ) => void,
    setHas: uncurry(NativeSet.prototype.has) as <T>(s: Set<T>, v: T) => boolean,
    strIndexOf: uncurry(String.prototype.indexOf),
    strLastIndexOf: uncurry(String.prototype.lastIndexOf),
    strSlice: uncurry(String.prototype.slice),
    strStartsWith: uncurry(String.prototype.startsWith),
    taBuffer: taSlot<ArrayBufferLike>('buffer'),
    taByteLength: taSlot<number>('byteLength'),
    taByteOffset: taSlot<number>('byteOffset'),
    taTag: taSlot<string | undefined>(NativeSymbol.toStringTag),
    u8Set: uncurry(
      NativeUint8Array.prototype.set as (
        this: Uint8Array,
        src: Uint8Array,
        offset?: number,
      ) => void,
    ),
    weakDeref: uncurry(NativeWeakRef.prototype.deref) as <T extends WeakKey>(
      r: WeakRef<T>,
    ) => T | undefined,
    weakMapGet: uncurry(NativeWeakMap.prototype.get) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
    ) => V | undefined,
    weakMapHas: uncurry(NativeWeakMap.prototype.has) as <K extends object>(
      m: WeakMap<K, unknown>,
      k: K,
    ) => boolean,
    weakMapSet: uncurry(NativeWeakMap.prototype.set) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
      v: V,
    ) => WeakMap<K, V>,
    weakSetAdd: uncurry(NativeWeakSet.prototype.add) as <K extends object>(
      s: WeakSet<K>,
      k: K,
    ) => WeakSet<K>,
    weakSetDelete: uncurry(NativeWeakSet.prototype.delete) as <K extends object>(
      s: WeakSet<K>,
      k: K,
    ) => boolean,
    weakSetHas: uncurry(NativeWeakSet.prototype.has) as <K extends object>(
      s: WeakSet<K>,
      k: K,
    ) => boolean,
  };
}

export const VFS_P = capturePrimordials();

/** True iff `value` is a genuine `Uint8Array` (checked by internal slot; no Proxy trap runs). */
export function isRealUint8Array(value: unknown): value is Uint8Array {
  return value !== null && typeof value === 'object' && VFS_P.taTag(value) === 'Uint8Array';
}

/** Read an own data property without consulting any prototype or invoking accessors. */
export function ownData(obj: object, key: string): unknown {
  const desc = VFS_P.ObjectGetOwnPropertyDescriptor(obj, key);
  return desc !== undefined && VFS_P.ObjectHasOwn(desc, 'value') ? desc.value : undefined;
}

/** Construct a view over `[start, start + length)` without calling species-sensitive `subarray`. */
export function viewOf(src: Uint8Array, start: number, length: number): Uint8Array {
  return new VFS_P.Uint8Array(VFS_P.taBuffer(src), VFS_P.taByteOffset(src) + start, length);
}

function assertReadRangePrimordial(position: number, length: number): void {
  if (!VFS_P.NumberIsSafeInteger(position) || position < 0) {
    throw new VFS_P.TypeError(
      `readFileRangeSync position must be a non-negative safe integer; got ${position}`,
    );
  }
  if (!VFS_P.NumberIsSafeInteger(length) || length < 0) {
    throw new VFS_P.TypeError(
      `readFileRangeSync length must be a non-negative safe integer; got ${length}`,
    );
  }
}

/**
 * A file. A range write (ADR-0576 §2) extends its bytes in place, in a backing with room, while
 * nothing outside the store holds them: reading {@link data} hands them out, and the next range
 * write copies once. Internal non-escaping reads (`copyFile`, WeakMap lookups) use
 * {@link readFileNodeBytes} without releasing `#room`; `describe()` hand-outs use
 * {@link readFileNodeBytesForExport}, which releases `#room` without touching `FileNode.prototype.data`.
 */
export class FileNode {
  readonly kind = 'file';
  /** Where it was put last ({@link place}). */
  parent: DirNode | undefined = undefined;
  name: string | undefined = undefined;
  #data: Uint8Array;
  /** `#data`'s backing (`#data` its prefix, zeros past it) while `#data` was never handed out. */
  #room: Uint8Array | undefined;
  constructor(
    data: Uint8Array,
    public mtime: number,
    public atime: number,
    public metadata: StatMetadata,
    public mode: number,
  ) {
    this.#data = data;
  }
  /** The file's bytes, exactly; the caller may keep them. */
  get data(): Uint8Array {
    this.#room = undefined;
    return this.#data;
  }
  get size(): number {
    return VFS_P.taByteLength(this.#data);
  }
  /** Bytes `[position, position + length)` clamped to EOF, a copy (nothing handed out). */
  range(position: number, length: number): Uint8Array {
    assertReadRangePrimordial(position, length);
    const size = VFS_P.taByteLength(this.#data);
    const start = VFS_P.MathMin(position, size);
    const len = VFS_P.MathMin(size, start + length) - start;
    const out = new VFS_P.Uint8Array(len);
    if (len > 0) VFS_P.u8Set(out, viewOf(this.#data, start, len));
    return out;
  }
  /** `pwrite`: `bytes` copied at `position` (`null`: the end), a gap zero-filled; the offset after them. */
  write(bytes: Uint8Array, position: number | null, now = VFS_P.DateNow()): number {
    if (!isRealUint8Array(bytes)) throw new VFS_P.TypeError('file data must be a Uint8Array');
    const size = VFS_P.taByteLength(this.#data);
    const start = position ?? size;
    // Linux: a write of no bytes changes nothing, not the size, not a time.
    const bytesLen = VFS_P.taByteLength(bytes);
    if (bytesLen === 0) return start;
    const end = start + bytesLen;
    const next = VFS_P.MathMax(size, end);
    let room = this.#room;
    if (room === undefined || VFS_P.taByteLength(room) < next) {
      // Doubling: n appends copy O(n) bytes in all.
      room = new VFS_P.Uint8Array(VFS_P.MathMax(next, size * 2));
      if (size > 0) VFS_P.u8Set(room, this.#data);
    }
    VFS_P.u8Set(room, bytes, start);
    this.#data = viewOf(room, 0, next);
    this.#room = room;
    this.#written(now);
    return end;
  }
  /** `bytes` in place of all of them, the file the same one; bytes read before stay as they were. */
  replace(bytes: Uint8Array, now = VFS_P.DateNow()): void {
    if (!isRealUint8Array(bytes)) throw new VFS_P.TypeError('file data must be a Uint8Array');
    this.#data = bytes;
    this.#room = undefined;
    this.#written(now);
  }
  /** `ftruncate`: cut, or extended with zeros. */
  truncate(size: number, now = VFS_P.DateNow()): void {
    const bytes = new VFS_P.Uint8Array(size);
    const kept = VFS_P.MathMin(size, VFS_P.taByteLength(this.#data));
    if (kept > 0) VFS_P.u8Set(bytes, viewOf(this.#data, 0, kept));
    this.replace(bytes, now);
  }
  /**
   * Strictly monotonic mtime: two writes within one clock tick must still bump it, else a same-size
   * edit is invisible to an mtime-trusting stat cache (isomorphic-git's racy-clean index shortcut
   * reports `git status` unchanged: silent data loss; ADR-0167).
   */
  #written(now: number): void {
    this.mtime = now <= this.mtime ? this.mtime + 1 : now;
    this.metadata.ctime = now;
  }
  static readBytes(node: FileNode): Uint8Array {
    return node.#data;
  }
  /** Read `#data` for hand-out (`describe()`): clears `#room` so a later range write copies once (ADR-0576). */
  static readBytesForExport(node: FileNode): Uint8Array {
    node.#room = undefined;
    return node.#data;
  }
  static is(value: unknown): value is FileNode {
    return value !== null && typeof value === 'object' && #data in value;
  }
}
VFS_P.ObjectSetPrototypeOf(FileNode.prototype, null);
VFS_P.ObjectFreeze(FileNode.prototype);
const readFileBytesInternal = FileNode.readBytes;
const readFileBytesForExportInternal = FileNode.readBytesForExport;
const checkFileNode = FileNode.is;

/** Private-slot reader for internal operations that never hand out references (`copyFile`, WeakMap lookup). */
export function readFileNodeBytes(node: FileNode): Uint8Array {
  return readFileBytesInternal(node);
}

/** Private-slot reader for hand-out (`describe()`): releases `#room` without touching `FileNode.prototype.data`. */
export function readFileNodeBytesForExport(node: FileNode): Uint8Array {
  return readFileBytesForExportInternal(node);
}

export function isFileNode(value: unknown): value is FileNode {
  return checkFileNode(value);
}

/** A directory node: private-field-branded with a frozen null prototype. */
export class DirNode {
  readonly kind = 'dir';
  #brand = true;
  parent: DirNode | undefined = undefined;
  name: string | undefined = undefined;
  readonly children: Map<string, Node>;
  /** Direct directory children, maintained with the map for stat(2). */
  subdirs = 0;
  sortedDirents: readonly VfsDirentRecord[] | null = null;
  constructor(
    public mtime: number,
    public atime: number,
    public metadata: StatMetadata,
    public mode: number,
  ) {
    void this.#brand;
    this.children = new VFS_P.Map<string, Node>();
    this.mode = mode & PERMISSION_BITS;
  }
  static is(value: unknown): value is DirNode {
    return value !== null && typeof value === 'object' && #brand in value;
  }
}
VFS_P.ObjectSetPrototypeOf(DirNode.prototype, null);
VFS_P.ObjectFreeze(DirNode.prototype);
const checkDirNode = DirNode.is;

export function isDirNode(value: unknown): value is DirNode {
  return checkDirNode(value);
}

/** A symbolic link node: private-field-branded with a frozen null prototype. */
export class LinkNode {
  readonly kind = 'link';
  #brand = true;
  parent: DirNode | undefined = undefined;
  name: string | undefined = undefined;
  constructor(
    public target: string,
    public mtime: number,
    public atime: number,
    public metadata: StatMetadata,
  ) {
    void this.#brand;
  }
  static is(value: unknown): value is LinkNode {
    return value !== null && typeof value === 'object' && #brand in value;
  }
}
VFS_P.ObjectSetPrototypeOf(LinkNode.prototype, null);
VFS_P.ObjectFreeze(LinkNode.prototype);
const checkLinkNode = LinkNode.is;

export function isLinkNode(value: unknown): value is LinkNode {
  return checkLinkNode(value);
}

export type Node = FileNode | DirNode | LinkNode;

/** Rename already checked its replacement. Otherwise the name was free before node creation. */
export function place(dir: DirNode, name: string, node: Node, replaced?: Node): void {
  const size = VFS_P.mapSize(dir.children);
  VFS_P.mapSet(dir.children, name, node);
  if (VFS_P.mapSize(dir.children) !== size) {
    if (node.kind === 'dir') dir.subdirs++;
  } else if (!replaced) {
    // Guest reentry (e.g. Date.now) filled the name. Recount only on this unexpected collision.
    dir.subdirs = 0;
    VFS_P.mapForEach(dir.children, (child) => {
      if (child.kind === 'dir') dir.subdirs++;
    });
  }
  dir.sortedDirents = null;
  node.parent = dir;
  node.name = name;
}

/** Remove the entry just resolved by rm or rename. */
export function removeChild(dir: DirNode, name: string, child: Node): void {
  VFS_P.mapDelete(dir.children, name);
  if (child.kind === 'dir') dir.subdirs--;
  dir.sortedDirents = null;
}

export function clearChildren(dir: DirNode): void {
  VFS_P.mapClear(dir.children);
  dir.subdirs = 0;
  dir.sortedDirents = null;
}
