/**
 * Primordial-isolated template layer pack, index and wire-state writer (ADR-0572 §1, §5, ADR-0626):
 * everything reachable during sandbox end-state capture over a template. Every builtin constructor,
 * method, and internal-slot getter is captured at module load; no species-sensitive methods
 * (`subarray`, `slice`) or prototype walks (`isPrototypeOf`) are used.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`. The pack is v4 (a file's loader analysis,
 * ADR-0572 Corrections 2026-12-21; its context wraps, ADR-0636), the state v2.
 */
import type { ModuleAnalysis } from '@riftydev/runtime-js/internal';
import {
  BLOB_FRAME,
  type ExplicitNode,
  FlatEntries,
  FsSnapshotError,
  type SnapshotFs,
  type SnapshotStat,
  encodeFlat,
  entryCost,
  isAllocationRangeError,
  nodeCharge,
  nodeSize,
  readOption,
  recordSize,
  snapshotTypeError,
  unrepresentable,
  validName,
  validTime,
} from './snapshot-encode.ts';

function capturePrimordials() {
  const {
    Array: NativeArray,
    DataView: NativeDataView,
    Float64Array: NativeFloat64Array,
    JSON: { parse: JSONParse, stringify: JSONStringify },
    Map: NativeMap,
    Math: { max: MathMax },
    Number: { isSafeInteger: NumberIsSafeInteger },
    Object: {
      defineProperty: ObjectDefineProperty,
      freeze: ObjectFreeze,
      getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor,
      getPrototypeOf: ObjectGetPrototypeOf,
      hasOwn: ObjectHasOwn,
      setPrototypeOf: ObjectSetPrototypeOf,
    },
    Reflect: { apply: reflectApply },
    String: { fromCharCode: StringFromCharCode },
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    Uint16Array: NativeUint16Array,
    WeakMap: NativeWeakMap,
  } = globalThis;
  const call = Function.prototype.call;
  const bind = Function.prototype.bind;
  const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
    bind.call(call, fn) as (self: T, ...args: A) => R;
  const TypedArrayPrototype = ObjectGetPrototypeOf(NativeUint8Array.prototype) as object;
  const slotOf =
    (on: object) =>
    <R>(key: PropertyKey) =>
      uncurry(ObjectGetOwnPropertyDescriptor(on, key)?.get as (this: unknown) => R);
  const taSlot = slotOf(TypedArrayPrototype);
  const dvSlot = slotOf(NativeDataView.prototype);
  class NullArray<T> extends NativeArray<T> {}
  ObjectSetPrototypeOf(NullArray.prototype, null);
  ObjectFreeze(NullArray.prototype);
  const packMagic = new NativeUint8Array([0x52, 0x49, 0x46, 0x54, 0x59, 0x54, 0x50, 0x4c]); // RIFTYTPL
  const stateMagic = new NativeUint8Array([0x52, 0x49, 0x46, 0x54, 0x59, 0x4c, 0x59, 0x52]); // RIFTYLYR
  return {
    Array: NativeArray,
    ArrayPrototype: NativeArray.prototype,
    DataView: NativeDataView,
    Float64Array: NativeFloat64Array,
    JSONParse,
    JSONStringify,
    Map: NativeMap,
    MathMax,
    NullArray,
    NumberIsSafeInteger,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectHasOwn,
    ObjectSetPrototypeOf,
    StringFromCharCode,
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    Uint16Array: NativeUint16Array,
    WeakMap: NativeWeakMap,
    arraySort: uncurry(
      NativeArray.prototype.sort as (
        this: string[],
        cmp: (a: string, b: string) => number,
      ) => string[],
    ),
    dvBuffer: dvSlot<ArrayBufferLike>('buffer'),
    dvByteOffset: dvSlot<number>('byteOffset'),
    dvGetFloat64: uncurry(NativeDataView.prototype.getFloat64),
    dvGetUint16: uncurry(NativeDataView.prototype.getUint16),
    dvGetUint32: uncurry(NativeDataView.prototype.getUint32),
    dvSetFloat64: uncurry(NativeDataView.prototype.setFloat64),
    dvSetUint16: uncurry(NativeDataView.prototype.setUint16),
    dvSetUint32: uncurry(NativeDataView.prototype.setUint32),
    f64Set: uncurry(
      NativeFloat64Array.prototype.set as (
        this: Float64Array,
        src: Float64Array,
        offset?: number,
      ) => void,
    ),
    mapForEach: uncurry(NativeMap.prototype.forEach) as <K, V>(
      m: Map<K, V>,
      cb: (value: V, key: K) => void,
    ) => void,
    mapGet: uncurry(NativeMap.prototype.get) as <K, V>(m: Map<K, V>, k: K) => V | undefined,
    mapHas: uncurry(NativeMap.prototype.has) as <K>(m: Map<K, unknown>, k: K) => boolean,
    mapSet: uncurry(NativeMap.prototype.set) as <K, V>(m: Map<K, V>, k: K, v: V) => Map<K, V>,
    weakMapGet: uncurry(NativeWeakMap.prototype.get) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
    ) => V | undefined,
    weakMapSet: uncurry(NativeWeakMap.prototype.set) as <K extends object, V>(
      m: WeakMap<K, V>,
      k: K,
      v: V,
    ) => WeakMap<K, V>,
    packMagic,
    reflectApply,
    stateMagic,
    strCharCodeAt: uncurry(String.prototype.charCodeAt),
    strIndexOf: uncurry(String.prototype.indexOf),
    strLastIndexOf: uncurry(String.prototype.lastIndexOf),
    strSlice: uncurry(String.prototype.slice),
    strStartsWith: uncurry(String.prototype.startsWith),
    taBuffer: taSlot<ArrayBufferLike>('buffer'),
    taByteLength: taSlot<number>('byteLength'),
    taByteOffset: taSlot<number>('byteOffset'),
    u8CopyWithin: uncurry(NativeUint8Array.prototype.copyWithin),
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

const cmpCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * vfs's `TemplateIndex` / `LayerRow` / `DescribedNode` / `LayeredFsSync`, structurally (as
 * `SnapshotFs` is `MemoryFsSync`'s): the published entry carries no `@riftydev/vfs` import; the
 * caller hands in the class ({@link LayeredClasses}).
 */
export type EntryTimes = SnapshotStat;
export interface TemplateEntry extends EntryTimes {
  readonly dir: boolean;
  readonly bytes: Uint8Array;
  /** Permission bits (a link's 0o777). */
  readonly mode: number;
  /** A link's target. */
  readonly link?: string;
}
export interface TemplateIndex {
  get(path: string): TemplateEntry | undefined;
  children(path: string): readonly string[];
  /** What the entry at `origin`, its subtree included, adds to a snapshot's budget (ADR-0567 §7) at `path`. */
  weight(origin: string, path: string): number;
  /** The longest path, code units: no origin is longer. */
  readonly longest: number;
  /** The most a state's wire bytes and charges exceed its count ({@link layeredStateBudget}) by: one row a template entry. */
  readonly slack: number;
  /** The loader's analysis of the file whose bytes these are (this index's own view), if packed. */
  analysis(bytes: Uint8Array): ModuleAnalysis | undefined;
}
export interface LayerRow {
  readonly kind: 'lazy' | 'ref';
  readonly path: string;
  readonly origin: string;
  readonly times: EntryTimes;
}
export type DescribedNode = ExplicitNode | LayerRow;
/** What the state is read from. */
export interface DescribableFs {
  describe(visit: (node: DescribedNode, depth: number) => void): void;
}
/** What `fromWire` reads of the explicit nodes besides {@link SnapshotFs}. */
export interface ExplicitFs {
  lstatSync(path: string): ReturnType<SnapshotFs['statSync']> & {
    readonly isSymbolicLink?: boolean;
    readonly mode?: number;
  };
  readlinkSync(path: string): string;
}
/** `LayeredFsSync`'s rebuild and the empty FS its explicit nodes are restored into. */
export interface LayeredClasses<L> {
  readonly MemoryFsSync: new () => SnapshotFs & ExplicitFs;
  readonly LayeredFsSync: {
    fromWire(
      index: TemplateIndex,
      explicit: SnapshotFs & ExplicitFs,
      rows: readonly LayerRow[],
    ): L | null;
  };
}

export const STATE_MAGIC = P.stateMagic;
export const LAYER_VERSION = 2;
const PACK_VERSION = 4;
const DIR = 1;
const FILE = 2;
const LINK = 3;
export const LAZY = 1;
export const REF = 2;
/** magic + version + blob length. */
export const STATE_HEAD = 16;
/** magic + version + entry count + longest path + slack. */
const PACK_HEAD = 32;
/** kind + mode + path length + four f64 times + two f64 + analysis offset and units. */
const PACK_RECORD = 63;
/** kind + two path lengths + four f64 times. */
const ROW = 41;

export interface PackEntry {
  readonly path: string;
  readonly dir: boolean;
  readonly bytes?: Uint8Array;
  readonly times: EntryTimes;
  /** Default: a create's (0o755 a directory, 0o644 a file). */
  readonly mode?: number;
  /** A link's target (`dir` false, no `bytes`). */
  readonly link?: string;
  /** A file's: runtime-js `analyzeModule` of its bytes. */
  readonly analysis?: ModuleAnalysis;
}

const isRow = (n: DescribedNode): n is LayerRow => n.kind === 'lazy' || n.kind === 'ref';

const parentOf = (p: string): string => P.strSlice(p, 0, P.strLastIndexOf(p, '/')) || '/';
const nameOf = (p: string): string => P.strSlice(p, P.strLastIndexOf(p, '/') + 1);

function depthOf(p: string): number {
  if (p === '/') return 0;
  let n = 0;
  for (let at = P.strIndexOf(p, '/'); at !== -1; at = P.strIndexOf(p, '/', at + 1)) n++;
  return n;
}
/** What one entry adds to a snapshot's budget (ADR-0567 §7); `size` null: a directory or a link. */
const ownCost = (path: string, size: number | null, link?: string): number =>
  recordSize(path.length, size, link) + entryCost(path.length, depthOf(path), link);

/** Fast-mode null-prototype template entry (explicit own `link` never consults `Object.prototype`). */
class TemplateEntryRecord implements TemplateEntry {
  constructor(
    readonly dir: boolean,
    readonly bytes: Uint8Array,
    readonly mode: number,
    readonly link: string | undefined,
    readonly mtimeMs: number,
    readonly atimeMs: number,
    readonly ctimeMs: number,
    readonly birthtimeMs: number,
  ) {}
}
P.ObjectSetPrototypeOf(TemplateEntryRecord.prototype, null);
P.ObjectFreeze(TemplateEntryRecord.prototype);

type Edit = NonNullable<NonNullable<ModuleAnalysis['cjs']>['edits']>[number];
type Wrap = Extract<Edit, { open: string }>;
type Flat = (number | string)[];
/**
 * A file's analysis as packed text (UTF-16): a JSON array of the syntax (`''` none), the helper
 * names and the edits (each `null` none; a replacement as 0, start, end, text; a wrap as 1, or 2 with
 * its `value`, start, end, open, close).
 */
function analysisText(a: ModuleAnalysis | undefined): string {
  if (a === undefined) return '';
  const cjs = a.cjs;
  const edits = cjs?.edits;
  let flat: Flat | null = null;
  if (edits !== undefined) {
    flat = new P.Array<number | string>();
    for (let i = 0, n = 0; i < edits.length; i++) {
      const e = edits[i] as Edit;
      const wrap = P.ObjectHasOwn(e, 'open') ? (e as Wrap) : undefined;
      flat[n++] = wrap === undefined ? 0 : P.ObjectHasOwn(wrap, 'value') && wrap.value ? 2 : 1;
      flat[n++] = e.start;
      flat[n++] = e.end;
      flat[n++] = wrap === undefined ? (e as Exclude<Edit, Wrap>).text : wrap.open;
      if (wrap !== undefined) flat[n++] = wrap.close;
    }
  }
  return P.JSONStringify([a.syntax ?? '', cjs === undefined ? null : cjs.helpers, flat]) as string;
}

/** Edits from their flat record: defined, not assigned (an assignment to a missing index calls a setter on `Array.prototype`). */
function editsOf(flat: Readonly<Flat> | null): Edit[] | undefined {
  if (flat === null) return undefined;
  const out: Edit[] = new P.Array<Edit>();
  for (let i = 0, n = 0; i < flat.length; n++) {
    const kind = flat[i++];
    const start = flat[i++];
    const end = flat[i++];
    const text = flat[i++];
    P.ObjectDefineProperty(out, n, {
      __proto__: null,
      value:
        kind === 0
          ? { __proto__: null, start, end, text }
          : { __proto__: null, start, end, open: text, close: flat[i++], value: kind === 2 },
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  return out;
}

/**
 * {@link analysisText} read back: own properties only (every field set, `undefined` too, so a
 * guest's `Object.prototype` lends none), no intrinsic read past load.
 */
function analysisOf(text: string): ModuleAnalysis {
  const record = P.JSONParse(text) as ['' | 'cjs' | 'esm', [string, string] | null, Flat | null];
  const syntax = record[0];
  const helpers = record[1];
  return {
    __proto__: null,
    syntax: syntax === '' ? undefined : syntax,
    cjs: helpers === null ? undefined : { __proto__: null, helpers, edits: editsOf(record[2]) },
  } as unknown as ModuleAnalysis;
}

/** Little-endian UTF-16 units of a record: a unit at a time, no array (its holes and writes reach `Array.prototype`). */
function recordText(pack: Uint8Array, o: number, units: number): string {
  let s = '';
  for (let at = o, end = o + 2 * units; at < end; at += 2)
    s += P.StringFromCharCode((pack[at] as number) | ((pack[at + 1] as number) << 8));
  return s;
}

const byPath = (x: PackEntry, y: PackEntry): number => cmpCodeUnits(x.path, y.path);
const sortEntries = P.arraySort as unknown as (
  list: PackEntry[],
  cmp: (x: PackEntry, y: PackEntry) => number,
) => PackEntry[];

/**
 * A template's pack: magic, version, entry count, longest path, slack, then per entry kind, mode,
 * path (UTF-16 code units), four times, two numbers — a file's offset and size in the bytes that
 * follow the records, a link's offset and target units there (UTF-16), a directory's subtree as
 * {@link TemplateIndex.weight} needs it (entries, budget) — and a file's analysis as offset and
 * units there ({@link analysisText}; 0 units: none). Written in path order (UTF-16 code units):
 * parents before their children, each directory's names as {@link TemplateIndex.children} returns them.
 */
export function packTemplate(given: readonly PackEntry[]): Uint8Array {
  const entries = new P.NullArray<PackEntry>();
  for (let i = 0; i < given.length; i++) entries[i] = given[i] as PackEntry;
  sortEntries(entries, byPath);

  let records = PACK_HEAD;
  let data = 0;
  let longest = 0;
  let slack = STATE_HEAD + 4;
  const trees = new P.Map<string, { n: number; cost: number }>();
  // One parent string per entry: a long path is hashed once, not at each lookup.
  const ups = new P.NullArray<string>();
  const analyses = new P.NullArray<string>();
  for (let i = 0; i < entries.length; i++) {
    ups[i] = parentOf((entries[i] as PackEntry).path);
    analyses[i] = analysisText((entries[i] as PackEntry).analysis);
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as PackEntry;
    const size =
      e.link === undefined
        ? e.bytes === undefined
          ? 0
          : P.taByteLength(e.bytes)
        : 2 * e.link.length;
    records += PACK_RECORD + 2 * e.path.length;
    if (!e.dir) data += size + 2 * (analyses[i] as string).length;
    longest = P.MathMax(longest, e.path.length);
    slack += ROW - recordSize(0, null) + 2 * e.path.length;
    const own = P.mapGet(trees, e.path) ?? { n: 0, cost: 0 };
    own.n += 1;
    own.cost += ownCost(e.path, e.dir || e.link !== undefined ? null : size, e.link);
    P.mapSet(trees, e.path, own);
    if (e.path === '/') continue;
    const parent = ups[i] as string;
    const up = P.mapGet(trees, parent) ?? { n: 0, cost: 0 };
    up.n += own.n;
    up.cost += own.cost;
    P.mapSet(trees, parent, up);
  }
  const out = new P.Uint8Array(records + data);
  const view = new P.DataView(P.taBuffer(out), P.taByteOffset(out), P.taByteLength(out));
  P.u8Set(out, P.packMagic, 0);
  P.dvSetUint32(view, 8, PACK_VERSION, true);
  P.dvSetUint32(view, 12, entries.length, true);
  P.dvSetFloat64(view, 16, longest, true);
  P.dvSetFloat64(view, 24, slack, true);
  let o = PACK_HEAD;
  let at = 0;
  // Where each written path's units start: a child's copies its parent's, then adds its name.
  const written = new P.Map<string, number>();
  const empty = new P.Uint8Array(0);
  for (let n = 0; n < entries.length; n++) {
    const e = entries[n] as PackEntry;
    out[o++] = e.dir ? DIR : e.link === undefined ? FILE : LINK;
    P.dvSetUint16(view, o, e.mode ?? (e.dir ? 0o755 : 0o644), true);
    o += 2;
    P.dvSetUint32(view, o, e.path.length, true);
    o += 4;
    const parent = ups[n] as string;
    const from = P.mapGet(written, parent);
    let i = 0;
    if (from !== undefined && e.path !== '/' && P.strStartsWith(e.path, parent)) {
      P.u8CopyWithin(out, o, from, from + 2 * parent.length);
      i = parent.length;
    }
    P.mapSet(written, e.path, o);
    for (o += 2 * i; i < e.path.length; i++, o += 2)
      P.dvSetUint16(view, o, P.strCharCodeAt(e.path, i), true);
    P.dvSetFloat64(view, o, e.times.mtimeMs, true);
    P.dvSetFloat64(view, o + 8, e.times.atimeMs, true);
    P.dvSetFloat64(view, o + 16, e.times.ctimeMs, true);
    P.dvSetFloat64(view, o + 24, e.times.birthtimeMs, true);
    o += 32;
    const tree = P.mapGet(trees, e.path) as { n: number; cost: number };
    const bytes = e.bytes ?? empty;
    const bytesLen = P.taByteLength(bytes);
    const link = e.link;
    P.dvSetFloat64(view, o, e.dir ? tree.n : at, true);
    P.dvSetFloat64(
      view,
      o + 8,
      e.dir ? tree.cost : link === undefined ? bytesLen : link.length,
      true,
    );
    o += 16;
    const analysis = e.dir ? '' : (analyses[n] as string);
    const own = link === undefined ? bytesLen : 2 * link.length;
    P.dvSetUint32(view, o, analysis.length === 0 ? 0 : at + own, true);
    P.dvSetUint32(view, o + 4, analysis.length, true);
    o += 8;
    if (e.dir) continue;
    if (link === undefined) {
      if (bytesLen > 0) P.u8Set(out, bytes, records + at);
      at += bytesLen;
    } else {
      for (let j = 0; j < link.length; j++, at += 2)
        P.dvSetUint16(view, records + at, P.strCharCodeAt(link, j), true);
    }
    for (let j = 0; j < analysis.length; j++, at += 2)
      P.dvSetUint16(view, records + at, P.strCharCodeAt(analysis, j), true);
  }
  return out;
}

/** Scratch code units for {@link readUtf16}: one view per string, never a per-unit array. */
let utf16Scratch = new P.Uint16Array(1024);
let utf16Room = 1024;

/** UTF-16 code units (little-endian) at byte `o` of `view` as a string, in chunks (no spread of a long path). */
export function readUtf16(view: DataView, o: number, units: number): string {
  if (units === 0) return '';
  // The view's bounds checked at both ends as `getUint16` would, before the scratch grows; then its bytes, several times faster.
  P.dvGetUint16(view, o, true);
  P.dvGetUint16(view, o + 2 * units - 2, true);
  if (units > utf16Room) {
    utf16Scratch = new P.Uint16Array(units);
    utf16Room = units;
  }
  const bytes = new P.Uint8Array(P.dvBuffer(view), P.dvByteOffset(view) + o, 2 * units);
  for (let j = 0, at = 0; j < units; j++, at += 2)
    utf16Scratch[j] = (bytes[at] as number) | ((bytes[at + 1] as number) << 8);
  let s = '';
  // A view by the captured constructor (`subarray` reads the species).
  for (let at = 0; at < units; at += 4096) {
    const n = units - at < 4096 ? units - at : 4096;
    const part = new P.Uint16Array(P.taBuffer(utf16Scratch), 2 * at, n) as unknown as number[];
    s += P.reflectApply(P.StringFromCharCode, undefined, part) as string;
  }
  return s;
}

/** An array with no prototype: a guest's `Array.prototype` setters miss its stores. Not a `NullArray`: V8 13.6 writes its elements several times slower. */
function bare<T>(): T[] {
  return P.ObjectSetPrototypeOf([], null) as T[];
}

/**
 * The index of a pack its own consumer built. File bytes are views into `pack` built via the
 * captured `Uint8Array` constructor (never species-sensitive `subarray`). Nothing hands one out:
 * a host op returns a copy, the guest's `fs` too, and an isolate has its own pack.
 */
export function templateIndex(pack: Uint8Array): TemplateIndex {
  const packBuffer = P.taBuffer(pack);
  const packOffset = P.taByteOffset(pack);
  const packLen = P.taByteLength(pack);
  const view = new P.DataView(packBuffer, packOffset, packLen);
  for (let i = 0; i < 8; i++)
    if (pack[i] !== P.packMagic[i]) throw new P.TypeError('templateIndex: not a template pack');
  if (P.dvGetUint32(view, 8, true) !== PACK_VERSION)
    throw new P.TypeError('templateIndex: pack version');
  const count = P.dvGetUint32(view, 12, true);
  const entries = new P.Map<string, TemplateEntry>();
  const kids = new P.Map<string, string[]>();
  const trees = new P.Map<string, { n: number; cost: number }>();
  const paths = bare<string>();
  const kinds = new P.Uint8Array(count);
  const modes = new P.Uint8Array(count * 2);
  const modeView = new P.DataView(P.taBuffer(modes), P.taByteOffset(modes), P.taByteLength(modes));
  const nums = new P.Float64Array(count * 6);
  // Each file's analysis: offset and units in the bytes after the records.
  const records = new P.Float64Array(count * 2);
  let o = PACK_HEAD;
  for (let n = 0; n < count; n++) {
    kinds[n] = pack[o++] as number;
    P.dvSetUint16(modeView, n * 2, P.dvGetUint16(view, o, true), true);
    o += 2;
    const units = P.dvGetUint32(view, o, true);
    o += 4;
    paths[n] = readUtf16(view, o, units);
    o += 2 * units;
    const ni = n * 6;
    nums[ni] = P.dvGetFloat64(view, o, true);
    nums[ni + 1] = P.dvGetFloat64(view, o + 8, true);
    nums[ni + 2] = P.dvGetFloat64(view, o + 16, true);
    nums[ni + 3] = P.dvGetFloat64(view, o + 24, true);
    o += 32;
    nums[ni + 4] = P.dvGetFloat64(view, o, true);
    nums[ni + 5] = P.dvGetFloat64(view, o + 8, true);
    records[n * 2] = P.dvGetUint32(view, o + 16, true);
    records[n * 2 + 1] = P.dvGetUint32(view, o + 20, true);
    o += 24;
  }
  const data = o;
  const empty = new P.Uint8Array(0);
  // A file's analysis by its bytes view: the embedder looks one up by the view its own read returns.
  const analyses = new P.WeakMap<Uint8Array, number>();
  for (let i = 0; i < count; i++) {
    const path = paths[i] as string;
    const kind = kinds[i] as number;
    const mode = P.dvGetUint16(modeView, i * 2, true);
    const ni = i * 6;
    const mtimeMs = nums[ni] as number;
    const atimeMs = nums[ni + 1] as number;
    const ctimeMs = nums[ni + 2] as number;
    const birthtimeMs = nums[ni + 3] as number;
    const a = nums[ni + 4] as number;
    const b = nums[ni + 5] as number;
    const dir = kind === DIR;
    const bytes = kind === FILE ? new P.Uint8Array(packBuffer, packOffset + data + a, b) : empty;
    if ((records[i * 2 + 1] as number) > 0) P.weakMapSet(analyses, bytes, i);
    const entry =
      kind === LINK
        ? new TemplateEntryRecord(
            dir,
            empty,
            0o777,
            readUtf16(view, data + a, b),
            mtimeMs,
            atimeMs,
            ctimeMs,
            birthtimeMs,
          )
        : new TemplateEntryRecord(
            dir,
            bytes,
            mode,
            undefined,
            mtimeMs,
            atimeMs,
            ctimeMs,
            birthtimeMs,
          );
    P.mapSet(entries, path, entry);
    if (dir) {
      P.mapSet(trees, path, { __proto__: null, n: a, cost: b } as unknown as {
        n: number;
        cost: number;
      });
      if (!P.mapHas(kids, path)) P.mapSet(kids, path, bare<string>());
    }
    if (path === '/') continue;
    const parent = parentOf(path);
    let list = P.mapGet(kids, parent);
    if (list === undefined) {
      list = bare<string>();
      P.mapSet(kids, parent, list);
    }
    list[list.length] = nameOf(path);
  }
  // Sorted already: `packTemplate` writes entries in path order.
  P.mapForEach(kids, (list) => {
    P.ObjectSetPrototypeOf(list, P.ArrayPrototype);
  });
  const none: readonly string[] = new P.Array();
  return {
    __proto__: null,
    get: (p: string) => P.mapGet(entries, p),
    children: (p: string) => P.mapGet(kids, p) ?? none,
    weight(origin: string, path: string) {
      const tree = P.mapGet(trees, origin);
      // Every path in it changes by the same prefix: what each entry there costs more or less.
      const moved = ownCost(path, null) - ownCost(origin, null);
      if (tree !== undefined) return tree.cost + tree.n * moved;
      const e = P.mapGet(entries, origin) as TemplateEntry;
      return ownCost(path, e.link === undefined ? P.taByteLength(e.bytes) : null, e.link);
    },
    longest: P.dvGetFloat64(view, 16, true),
    slack: P.dvGetFloat64(view, 24, true),
    analysis(bytes: Uint8Array) {
      const i = P.weakMapGet(analyses, bytes);
      return i === undefined
        ? undefined
        : analysisOf(
            recordText(pack, data + (records[i * 2] as number), records[i * 2 + 1] as number),
          );
    },
  } as unknown as TemplateIndex;
}

export const layerTooLarge = (maxBytes: number): FsSnapshotError =>
  new FsSnapshotError(
    'ERR_FS_SNAPSHOT_TOO_LARGE',
    `the state needs more than maxBytes ${maxBytes} (bytes + 384 per entry or row + 8 per path code unit + 80 per level of depth)`,
  );

/** Compact flat buffer of validated layer rows (zero per-row JS objects retained). */
class FlatRows {
  count = 0;
  private cap = 64;
  kinds: Uint8Array = new P.Uint8Array(64);
  times: Float64Array = new P.Float64Array(64 * 4);
  readonly paths: string[] = new P.NullArray<string>();
  readonly origins: string[] = new P.NullArray<string>();

  pushRow(r: LayerRow): void {
    const path = r.path;
    const origin = r.origin;
    if (typeof path !== 'string' || typeof origin !== 'string')
      throw unrepresentable('a path or origin that is not a string');
    if (path !== '/' && !validName(nameOf(path)))
      throw unrepresentable("a name that is empty, '.', '..', holds '/' or NUL, or is too long");
    const t = r.times;
    if (t === null || typeof t !== 'object')
      throw unrepresentable('a time outside the Date range or not finite');
    const mtimeMs = t.mtimeMs;
    const atimeMs = t.atimeMs;
    const ctimeMs = t.ctimeMs;
    const birthtimeMs = t.birthtimeMs;
    if (
      !validTime(mtimeMs) ||
      !validTime(atimeMs) ||
      !validTime(ctimeMs) ||
      !validTime(birthtimeMs)
    )
      throw unrepresentable('a time outside the Date range or not finite');

    const idx = this.count;
    if (idx === this.cap) {
      const nextCap = this.cap * 2;
      const nextKinds = new P.Uint8Array(nextCap);
      P.u8Set(nextKinds, this.kinds);
      this.kinds = nextKinds;
      const nextTimes = new P.Float64Array(nextCap * 4);
      P.f64Set(nextTimes, this.times);
      this.times = nextTimes;
      this.cap = nextCap;
    }
    this.kinds[idx] = r.kind === 'lazy' ? LAZY : REF;
    const ti = idx * 4;
    this.times[ti] = mtimeMs;
    this.times[ti + 1] = atimeMs;
    this.times[ti + 2] = ctimeMs;
    this.times[ti + 3] = birthtimeMs;
    this.paths[idx] = path;
    this.origins[idx] = origin;
    this.count = idx + 1;
  }
}
P.ObjectSetPrototypeOf(FlatRows.prototype, null);
P.ObjectFreeze(FlatRows.prototype);

function checkLayerMaxBytes(options: { maxBytes: number }, ownDataOnly: boolean): number {
  if (typeof options !== 'object' || options === null)
    throw snapshotTypeError('snapshot options must be an object');
  const maxBytes = readOption(options, 'maxBytes', ownDataOnly) as number;
  if (!P.NumberIsSafeInteger(maxBytes) || maxBytes < 1)
    throw snapshotTypeError('snapshot maxBytes must be a positive safe integer');
  return maxBytes;
}

/**
 * The state cap's count of `fs`: what `snapshotBudget` says of the same tree without a template
 * (ADR-0567 §7) — an untouched template entry counts what it would as the sandbox's own, so a call
 * over a template is refused exactly when it was before the layer. Never an encode, and never a
 * walk of what a row stands for.
 */
export function layeredStateBudget(fs: DescribableFs, index: TemplateIndex): number {
  let n = BLOB_FRAME;
  fs.describe((d, depth) => {
    if (isRow(d)) n += index.weight(d.origin, d.path);
    else n += nodeSize(d) + nodeCharge(d, depth);
  });
  return n;
}

const MAX_U32 = 0xffff_ffff;

/**
 * Capture layered wire state from a pre-bound `describe` callback (no dynamic `fs.describe` lookup).
 * Validates every field before calling `nodeSize`/`nodeCharge`, rejects `blobSize` or `rowCount`
 * past the u32 header width before allocating, catches OOM across the entire collect + allocate +
 * encode pass, and writes the inner blob directly at `STATE_HEAD` without species-sensitive
 * `subarray`.
 */
export function writeLayeredStateFromDescribe(
  describe: (visit: (node: DescribedNode, depth: number) => void) => void,
  options: { maxBytes: number },
  ownDataOnly = true,
): Uint8Array {
  const maxBytes = checkLayerMaxBytes(options, ownDataOnly);
  try {
    const entries = new FlatEntries();
    const rows = new FlatRows();
    let size = STATE_HEAD + BLOB_FRAME + 4;
    let blobSize = BLOB_FRAME;
    let charges = 0;
    describe((n, depth) => {
      if (isRow(n)) {
        rows.pushRow(n);
        if (rows.count > MAX_U32) throw layerTooLarge(maxBytes);
        size += ROW + 2 * (n.path.length + n.origin.length);
        charges += entryCost(n.path.length, depth);
      } else {
        // `pushNode` validates path, times, mode, target, and file bytes BEFORE nodeSize/nodeCharge.
        entries.pushNode(n);
        if (n.path !== '/' && !validName(nameOf(n.path)))
          throw unrepresentable(
            "a name that is empty, '.', '..', holds '/' or NUL, or is too long",
          );
        const sz = nodeSize(n);
        blobSize += sz;
        if (blobSize > MAX_U32) throw layerTooLarge(maxBytes);
        size += sz;
        charges += nodeCharge(n, depth);
      }
      if (size + charges > maxBytes) throw layerTooLarge(maxBytes);
    });
    let out: Uint8Array;
    try {
      out = new P.Uint8Array(size);
    } catch {
      throw layerTooLarge(maxBytes);
    }
    const view = new P.DataView(P.taBuffer(out), P.taByteOffset(out), P.taByteLength(out));
    P.u8Set(out, P.stateMagic, 0);
    P.dvSetUint32(view, 8, LAYER_VERSION, true);
    P.dvSetUint32(view, 12, blobSize, true);
    encodeFlat(entries, null, out, STATE_HEAD);
    let o = STATE_HEAD + blobSize;
    const rowCount = rows.count;
    P.dvSetUint32(view, o, rowCount, true);
    o += 4;
    const units = (t: string): void => {
      P.dvSetUint32(view, o, t.length, true);
      o += 4;
      for (let i = 0; i < t.length; i++, o += 2)
        P.dvSetUint16(view, o, P.strCharCodeAt(t, i), true);
    };
    const rowKinds = rows.kinds;
    const rowPaths = rows.paths;
    const rowOrigins = rows.origins;
    const rowTimes = rows.times;
    for (let i = 0; i < rowCount; i++) {
      const ti = i * 4;
      out[o++] = rowKinds[i] as number;
      units(rowPaths[i] as string);
      units(rowOrigins[i] as string);
      P.dvSetFloat64(view, o, rowTimes[ti] as number, true);
      P.dvSetFloat64(view, o + 8, rowTimes[ti + 1] as number, true);
      P.dvSetFloat64(view, o + 16, rowTimes[ti + 2] as number, true);
      P.dvSetFloat64(view, o + 24, rowTimes[ti + 3] as number, true);
      o += 32;
    }
    return out;
  } catch (error) {
    if (isAllocationRangeError(error)) throw layerTooLarge(maxBytes);
    throw error;
  }
}

/**
 * `fs`'s state as wire bytes, written in place: one buffer of exactly its size. Over `maxBytes`
 * (its bytes + a charge per node and row) refused first; what the reader refuses is refused here.
 */
export function writeLayeredState(fs: DescribableFs, options: { maxBytes: number }): Uint8Array {
  return writeLayeredStateFromDescribe((visit) => fs.describe(visit), options, false);
}
