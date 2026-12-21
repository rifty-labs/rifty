/**
 * Primordial-isolated FS snapshot encoder (format v2, ADR-0567, ADR-0596): everything reachable
 * during sandbox end-state capture (`snapshotFs`, `encode`, `FsSnapshotError`, budget helpers).
 * Every builtin constructor, method and getter is captured at module load so guest code replacing
 * intrinsics or installing prototype traps cannot observe, corrupt, forge or hang capture.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`.
 */

/** The template a snapshot belongs to (ADR-0567 §4). */
export interface SnapshotTemplate {
  readonly id: string;
  readonly version: string;
}

export interface SnapshotOptions {
  /** Recorded at snapshot; restore requires the same (both `null`, or equal strings). */
  readonly template: SnapshotTemplate | null;
  /**
   * Budget either direction accepts: the blob's bytes + 384 per entry + 8 per
   * code unit of each entry's path + 80 per level of its depth (ADR-0567 §7).
   * Bounds memory (limit under 2 × maxBytes + 16 MiB) and time.
   */
  readonly maxBytes: number;
}

export type FsSnapshotErrorCode =
  | 'ERR_FS_SNAPSHOT_TOO_LARGE'
  | 'ERR_FS_SNAPSHOT_CORRUPT'
  | 'ERR_FS_SNAPSHOT_VERSION'
  | 'ERR_FS_SNAPSHOT_TEMPLATE'
  | 'ERR_FS_SNAPSHOT_UNREPRESENTABLE'
  | 'ERR_FS_SNAPSHOT_INCOMPLETE'
  | 'ERR_FS_SNAPSHOT_NOT_FRESH';

function capturePrimordials() {
  const {
    Array: NativeArray,
    DataView: NativeDataView,
    Error: NativeError,
    Math: { abs: MathAbs },
    Number: {
      POSITIVE_INFINITY,
      isFinite: NumberIsFinite,
      isInteger: NumberIsInteger,
      isSafeInteger: NumberIsSafeInteger,
    },
    Object: {
      defineProperty: ObjectDefineProperty,
      getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor,
      getPrototypeOf: ObjectGetPrototypeOf,
      hasOwn: ObjectHasOwn,
      setPrototypeOf: ObjectSetPrototypeOf,
    },
    RangeError: NativeRangeError,
    Symbol: NativeSymbol,
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    Uint32Array: NativeUint32Array,
  } = globalThis;
  const call = Function.prototype.call;
  const bind = Function.prototype.bind;
  const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
    bind.call(call, fn) as (self: T, ...args: A) => R;
  const TypedArrayPrototype = ObjectGetPrototypeOf(NativeUint8Array.prototype) as object;
  const taSlot = <R>(key: PropertyKey) =>
    uncurry(ObjectGetOwnPropertyDescriptor(TypedArrayPrototype, key)?.get as (this: unknown) => R);
  // CRC-32 (ISO-HDLC, zlib's `crc32`), slicing-by-8: one 8 KiB table built at load.
  const crcTable = new NativeUint32Array(8 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++) {
    for (let t = 1; t < 8; t++) {
      const prev = crcTable[(t - 1) * 256 + n] as number;
      crcTable[t * 256 + n] = (crcTable[prev & 0xff] as number) ^ (prev >>> 8);
    }
  }
  const magic = new NativeUint8Array([0x52, 0x49, 0x46, 0x54, 0x59, 0x46, 0x53, 0x00]);
  return {
    Array: NativeArray,
    DataView: NativeDataView,
    Error: NativeError,
    MathAbs,
    NumberIsFinite,
    NumberIsInteger,
    NumberIsSafeInteger,
    ObjectDefineProperty,
    ObjectGetOwnPropertyDescriptor,
    ObjectHasOwn,
    ObjectPrototypeIsPrototypeOf: uncurry(Object.prototype.isPrototypeOf) as (
      proto: object,
      value: unknown,
    ) => boolean,
    ObjectSetPrototypeOf,
    POSITIVE_INFINITY,
    RangeErrorPrototype: NativeRangeError.prototype,
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    crcTable,
    dvSetFloat64: uncurry(NativeDataView.prototype.setFloat64),
    dvSetUint16: uncurry(NativeDataView.prototype.setUint16),
    dvSetUint32: uncurry(NativeDataView.prototype.setUint32),
    magic,
    strCharCodeAt: uncurry(String.prototype.charCodeAt),
    strIncludes: uncurry(String.prototype.includes),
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
  };
}
const P = capturePrimordials();

const BaseError: ErrorConstructor = P.Error;

/** A refused snapshot or restore. `message` = `<code>: <fixed text>`; never carries blob bytes. */
export class FsSnapshotError extends BaseError {
  readonly code!: FsSnapshotErrorCode;
  constructor(code: FsSnapshotErrorCode, detail: string) {
    const message = `${code}: ${detail}`;
    super(message);
    P.ObjectDefineProperty(this, 'name', {
      __proto__: null,
      value: 'FsSnapshotError',
      writable: true,
      enumerable: false,
      configurable: true,
    } as PropertyDescriptor);
    P.ObjectDefineProperty(this, 'message', {
      __proto__: null,
      value: message,
      writable: true,
      enumerable: false,
      configurable: true,
    } as PropertyDescriptor);
    P.ObjectDefineProperty(this, 'code', {
      __proto__: null,
      value: code,
      writable: false,
      enumerable: true,
      configurable: false,
    } as PropertyDescriptor);
  }
}

/** The times of an entry, restored verbatim (`ino` is renewed, ADR-0567 §1). */
export interface SnapshotStat {
  readonly mtimeMs: number;
  readonly atimeMs: number;
  readonly ctimeMs: number;
  readonly birthtimeMs: number;
}

/** The rifty FS surface the codec uses; `MemoryFsSync` (`@riftydev/vfs`) implements it. */
export interface SnapshotFs {
  readdirSync(
    path: string,
  ): readonly { readonly name: string; readonly isFile: boolean; readonly isDirectory: boolean }[];
  /** A store's: never follows a link (ADR-0596). */
  statSync(path: string): {
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly mtime?: number;
    readonly atime?: number;
    readonly metadata?: {
      readonly ino: number;
      readonly birthtime: number;
      readonly ctime: number;
    };
  };
  readFileBytesSync(path: string): Uint8Array;
  /** `mode` on create, verbatim (no umask). */
  writeFileSync(path: string, data: Uint8Array, mode: number): void;
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void;
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void;
  symlinkSync(target: string, path: string): void;
  chmodSync(path: string, mode: number): void;
  /** Set the four times of an existing entry exactly. */
  restoreStatSync(path: string, stat: SnapshotStat): void;
  /** Every entry, pre-order, siblings in code-unit order, no path resolved (`MemoryFsSync#describe`). */
  describe(visit: (node: SnapshotNode, depth: number) => void): void;
}
/** One entry as a record: a directory or file with its permission bits, or a link and its target. */
export type ExplicitNode =
  | {
      readonly kind: 'dir';
      readonly path: string;
      readonly times: SnapshotStat;
      readonly mode: number;
    }
  | {
      readonly kind: 'file';
      readonly path: string;
      readonly times: SnapshotStat;
      readonly mode: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: 'link';
      readonly path: string;
      readonly times: SnapshotStat;
      readonly target: string;
    };
/** An entry as {@link SnapshotFs.describe} gives it: a directory names its children. */
export type SnapshotNode =
  | (ExplicitNode & { readonly kind: 'dir'; readonly names: readonly string[] })
  | Exclude<ExplicitNode, { readonly kind: 'dir' }>;

export const MAGIC = P.magic;
/** Written; read: 1 and 2. */
export const VERSION = 2;
export const DIR = 1;
export const FILE = 2;
/** v2 on. */
export const LINK = 3;
export const END = 0;
export const MAX_MODE = 0o7777;
/** magic + version + template flag. */
export const HEADER = 13;
/** kind + path length + four f64 times. */
const RECORD = 37;
/** A directory's or file's permission bits. */
export const MODE_BYTES = 2;
/** A link's target length. */
export const TARGET_HEAD = 4;
export const CRC_BYTES = 4;
/** A blob's encoded size beyond its records: header, end marker, CRC (no template). */
export const BLOB_FRAME = HEADER + 1 + CRC_BYTES;
/**
 * A record's encoded size for a path of `units` code units: a directory's (`file` null), a
 * file's of `file` bytes, or a link's to `target`.
 */
export const recordSize = (units: number, file: number | null, target?: string): number =>
  target === undefined
    ? RECORD + MODE_BYTES + 2 * units + (file === null ? 0 : 8 + file)
    : RECORD + 2 * units + TARGET_HEAD + 2 * target.length;
const MAX_TEMPLATE_UNITS = 0xffff;
/**
 * Longest name V8 hashes by its content: longer strings hash by length alone,
 * so equal-length long names would make every Map of names quadratic (in this
 * decoder and in rifty's directory maps).
 */
export const MAX_NAME_UNITS = 16_383;
/**
 * Budget an entry takes from `maxBytes` beyond its bytes: restoring one costs
 * ~670 B of memory at the peak and ~1.2 µs (measured, ADR-0567 §7), so a blob
 * dense in entries stays within ~2 × `maxBytes` like one dense in bytes.
 */
export const ENTRY_COST = 384;
/**
 * Budget per code unit of an entry's path: decoding, checking and hashing a
 * long name costs tens of ns a unit (measured, ADR-0567 §7).
 */
export const PATH_COST = 8;
/**
 * Budget per level of an entry's depth: each FS call resolves the path from
 * `/` segment by segment (~1 µs a level across restore's calls, measured).
 * With PATH_COST, no tree shape costs more time per budget byte than flat
 * entries (ADR-0567 §7).
 */
export const DEPTH_COST = 80;
/** The Date range, ms: a time a `fs.Stats` Date can hold. */
const MAX_TIME = 8.64e15;

function newNullArray<T>(): T[] {
  const out = new P.Array<T>();
  P.ObjectSetPrototypeOf(out, null);
  return out;
}

/** Read an own data property without consulting `Object.prototype` or running accessors. */
export function ownData(obj: object, key: string): unknown {
  const desc = P.ObjectGetOwnPropertyDescriptor(obj, key);
  return desc !== undefined && P.ObjectHasOwn(desc, 'value') ? desc.value : undefined;
}

/** True iff `value` is a genuine `Uint8Array` (checked by internal slot; no Proxy trap runs). */
export function isRealUint8Array(value: unknown): value is Uint8Array {
  return value !== null && typeof value === 'object' && P.taTag(value) === 'Uint8Array';
}

/** Byte length of a file's bytes: slot read for real `Uint8Array`, own data `byteLength` for test fakes. */
export function fileByteLength(bytes: unknown): number {
  if (isRealUint8Array(bytes)) return P.taByteLength(bytes);
  if (bytes !== null && typeof bytes === 'object') {
    const len = ownData(bytes, 'byteLength');
    if (typeof len === 'number') return len;
  }
  throw unrepresentable('file bytes are not a Uint8Array');
}

export const validTime = (t: number): boolean => P.NumberIsFinite(t) && P.MathAbs(t) <= MAX_TIME;
const validMode = (mode: number): boolean =>
  P.NumberIsInteger(mode) && mode >= 0 && mode <= MAX_MODE;
/** A target Linux can hold: not empty, no NUL. */
export const validTarget = (target: string): boolean =>
  typeof target === 'string' && target.length > 0 && !P.strIncludes(target, '\0');

/** A directory entry name the format carries: not empty, `.`, `..`, no `/` or NUL, not overlong. */
export function validName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= MAX_NAME_UNITS &&
    name !== '.' &&
    name !== '..' &&
    !P.strIncludes(name, '/') &&
    !P.strIncludes(name, '\0')
  );
}

export function crc32(bytes: Uint8Array, end: number): number {
  const t = P.crcTable;
  let c = 0xffffffff;
  let i = 0;
  for (; i + 8 <= end; i += 8) {
    const a =
      c ^
      ((bytes[i] as number) |
        ((bytes[i + 1] as number) << 8) |
        ((bytes[i + 2] as number) << 16) |
        ((bytes[i + 3] as number) << 24));
    c =
      (t[1792 + (a & 0xff)] as number) ^
      (t[1536 + ((a >>> 8) & 0xff)] as number) ^
      (t[1280 + ((a >>> 16) & 0xff)] as number) ^
      (t[1024 + (a >>> 24)] as number) ^
      (t[768 + (bytes[i + 4] as number)] as number) ^
      (t[512 + (bytes[i + 5] as number)] as number) ^
      (t[256 + (bytes[i + 6] as number)] as number) ^
      (t[bytes[i + 7] as number] as number);
  }
  for (; i < end; i++) c = (t[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function checkOptions(options: SnapshotOptions): SnapshotOptions {
  if (typeof options !== 'object' || options === null)
    throw new P.TypeError('snapshot options must be an object');
  const template = ownData(options, 'template') as SnapshotTemplate | null | undefined;
  const maxBytes = ownData(options, 'maxBytes') as number;
  if (!P.NumberIsSafeInteger(maxBytes) || maxBytes < 1)
    throw new P.TypeError('snapshot maxBytes must be a positive safe integer');
  let checkedTemplate: SnapshotTemplate | null = null;
  if (template !== null) {
    if (typeof template !== 'object' || template === undefined)
      throw new P.TypeError('snapshot template must be {id, version} or null');
    const id = ownData(template, 'id');
    const version = ownData(template, 'version');
    if (
      typeof id !== 'string' ||
      id.length === 0 ||
      id.length > MAX_TEMPLATE_UNITS ||
      typeof version !== 'string' ||
      version.length === 0 ||
      version.length > MAX_TEMPLATE_UNITS
    )
      throw new P.TypeError(
        'snapshot template id and version must be strings of 1..65535 code units',
      );
    checkedTemplate = { __proto__: null, id, version } as unknown as SnapshotTemplate;
  }
  return { __proto__: null, template: checkedTemplate, maxBytes } as unknown as SnapshotOptions;
}

export interface Entry {
  readonly kind: typeof DIR | typeof FILE | typeof LINK;
  readonly path: string;
  readonly stat: SnapshotStat;
  /** A link's: unused. */
  readonly mode: number;
  readonly data: Uint8Array | null;
  readonly target: string | null;
}

export const unrepresentable = (what: string): FsSnapshotError =>
  new FsSnapshotError('ERR_FS_SNAPSHOT_UNREPRESENTABLE', what);

function timesOf(t: SnapshotStat): SnapshotStat {
  const { mtimeMs, atimeMs, ctimeMs, birthtimeMs } = t;
  // What the reader refuses, the writer refuses first (ADR-0567 §5).
  if (!validTime(mtimeMs) || !validTime(atimeMs) || !validTime(ctimeMs) || !validTime(birthtimeMs))
    throw unrepresentable('a time outside the Date range or not finite');
  return {
    __proto__: null,
    mtimeMs,
    atimeMs,
    ctimeMs,
    birthtimeMs,
  } as unknown as SnapshotStat;
}

/**
 * Budget one entry takes beyond its bytes, for a path of `units` code units (ADR-0567 §7); a
 * link's target units are charged as a path's (decoded alike).
 */
export const entryCost = (units: number, depth: number, target?: string): number =>
  ENTRY_COST +
  PATH_COST * (units + (target === undefined ? 0 : target.length)) +
  DEPTH_COST * depth;

/** `node` as a record; what the reader refuses is refused here first (ADR-0567 §5). */
export function entryOf(node: ExplicitNode): Entry {
  const { path } = node;
  if (typeof path !== 'string') throw unrepresentable('a path that is not a string');
  const stat = timesOf(node.times);
  if (node.kind === 'link') {
    if (!validTarget(node.target)) throw unrepresentable('a link target empty or holding NUL');
    return {
      __proto__: null,
      kind: LINK,
      path,
      stat,
      mode: 0o777,
      data: null,
      target: node.target,
    } as unknown as Entry;
  }
  if (!validMode(node.mode)) throw unrepresentable('a mode outside 0..0o7777');
  if (node.kind === 'file') {
    // Length validated here (`fileByteLength`); `encode` requires a real `Uint8Array` before copying.
    fileByteLength(node.bytes);
    return {
      __proto__: null,
      kind: FILE,
      path,
      stat,
      mode: node.mode,
      data: node.bytes,
      target: null,
    } as unknown as Entry;
  }
  return {
    __proto__: null,
    kind: DIR,
    path,
    stat,
    mode: node.mode,
    data: null,
    target: null,
  } as unknown as Entry;
}

/** `node`'s record size and budget charge at `depth`. */
export const nodeSize = (node: ExplicitNode): number =>
  recordSize(
    node.path.length,
    node.kind === 'file' ? fileByteLength(node.bytes) : null,
    node.kind === 'link' ? node.target : undefined,
  );
export const nodeCharge = (node: ExplicitNode, depth: number): number =>
  entryCost(node.path.length, depth, node.kind === 'link' ? node.target : undefined);

/** The whole tree of `fs` as one blob (ADR-0567 §1). Throws `ERR_FS_SNAPSHOT_TOO_LARGE` before allocating. */
export function snapshotFs(fs: SnapshotFs, options: SnapshotOptions): Uint8Array {
  const { template, maxBytes } = checkOptions(options);
  try {
    return writeSnapshot(fs, template, maxBytes);
  } catch (error) {
    // An allocation the isolate's memory limit refused: a refusal, not a crash; the FS is untouched.
    if (
      error !== null &&
      typeof error === 'object' &&
      P.ObjectPrototypeIsPrototypeOf(P.RangeErrorPrototype, error)
    )
      throw new FsSnapshotError(
        'ERR_FS_SNAPSHOT_TOO_LARGE',
        'out of memory building the snapshot (size the memory limit for 2 × maxBytes + 16 MiB)',
      );
    throw error;
  }
}

/** The codec's budget of `fs`'s tree: the least `maxBytes` its snapshot fits (no template). */
export function snapshotBudget(fs: SnapshotFs): number {
  const { size, charges } = walk(fs, null, P.POSITIVE_INFINITY);
  return size + charges;
}

/** The tree in snapshot order, its encoded size and its charges; over `maxBytes` throws first. */
function walk(
  fs: SnapshotFs,
  template: SnapshotTemplate | null,
  maxBytes: number,
): { entries: Entry[]; size: number; charges: number } {
  let size =
    HEADER +
    (template === null ? 0 : 4 + 2 * (template.id.length + template.version.length)) +
    1 +
    CRC_BYTES;
  // Budget charged beyond the bytes: per entry and per code unit of its path.
  let charges = 0;
  const tooLarge = () =>
    new FsSnapshotError(
      'ERR_FS_SNAPSHOT_TOO_LARGE',
      `the tree needs more than maxBytes ${maxBytes} (bytes + ${ENTRY_COST} per entry + ${PATH_COST} per path code unit + ${DEPTH_COST} per level of depth)`,
    );
  const entries = newNullArray<Entry>();
  let entryCount = 0;
  // Pre-order, siblings in code-unit order; iterative (no recursion on depth). A directory's
  // names are judged before its own charge, as when it was listed by path.
  fs.describe((node, depth) => {
    entries[entryCount++] = entryOf(node);
    if (node.kind === 'dir') {
      const names = node.names;
      for (let i = 0; i < names.length; i++) {
        if (!validName(names[i] as string))
          throw unrepresentable(
            `a name that is empty, '.', '..', holds '/' or NUL, or exceeds ${MAX_NAME_UNITS} code units`,
          );
      }
    }
    size += nodeSize(node);
    charges += nodeCharge(node, depth);
    if (size + charges > maxBytes) throw tooLarge();
  });
  return { __proto__: null, entries, size, charges } as unknown as {
    entries: Entry[];
    size: number;
    charges: number;
  };
}

function writeSnapshot(
  fs: SnapshotFs,
  template: SnapshotTemplate | null,
  maxBytes: number,
): Uint8Array {
  const { entries, size } = walk(fs, template, maxBytes);
  const out = new P.Uint8Array(size);
  encode(entries, template, out);
  return out;
}

/** `entries` (snapshot order) as one blob into `out`, exactly its size. */
export function encode(
  entries: readonly Entry[],
  template: SnapshotTemplate | null,
  out: Uint8Array,
): void {
  const view = new P.DataView(P.taBuffer(out), P.taByteOffset(out), P.taByteLength(out));
  P.u8Set(out, P.magic, 0);
  P.dvSetUint32(view, 8, VERSION, true);
  let o = 12;
  const units = (text: string) => {
    for (let i = 0; i < text.length; i++, o += 2)
      P.dvSetUint16(view, o, P.strCharCodeAt(text, i), true);
  };
  if (template === null) out[o++] = 0;
  else {
    out[o++] = 1;
    P.dvSetUint16(view, o, template.id.length, true);
    o += 2;
    units(template.id);
    P.dvSetUint16(view, o, template.version.length, true);
    o += 2;
    units(template.version);
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as Entry;
    const { kind, path, stat, mode, data, target } = entry;
    out[o++] = kind;
    P.dvSetUint32(view, o, path.length, true);
    o += 4;
    units(path);
    P.dvSetFloat64(view, o, stat.mtimeMs, true);
    P.dvSetFloat64(view, o + 8, stat.atimeMs, true);
    P.dvSetFloat64(view, o + 16, stat.ctimeMs, true);
    P.dvSetFloat64(view, o + 24, stat.birthtimeMs, true);
    o += 32;
    if (target !== null) {
      P.dvSetUint32(view, o, target.length, true);
      o += 4;
      units(target);
      continue;
    }
    P.dvSetUint16(view, o, mode, true);
    o += 2;
    if (data !== null) {
      if (!isRealUint8Array(data)) throw unrepresentable('file bytes are not a Uint8Array');
      const len = P.taByteLength(data);
      P.dvSetFloat64(view, o, len, true);
      o += 8;
      if (len > 0) P.u8Set(out, data, o);
      o += len;
    }
  }
  out[o++] = END;
  P.dvSetUint32(view, o, crc32(out, o), true);
}
