/**
 * Primordial-isolated template layer pack v5 encoder & index (ADR-0572 §1, Corrections 2026-12-21,
 * ADR-0636, pack v5 ESM transform plans). Every builtin constructor, method, and internal-slot
 * getter is captured at module load; no species-sensitive methods (`subarray`, `slice`) or
 * prototype walks (`isPrototypeOf`) are used.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`. Pack v5 adds UTF-8 precomputed ESM
 * transform plans (`esmPlanOffset: u32`, `esmPlanBytes: u32`) alongside CJS/syntax `ModuleAnalysis`
 * and validates every offset/length against pack bounds.
 */
import type { ModuleAnalysis } from '@riftydev/runtime-js/internal';
import { type SnapshotStat, entryCost, recordSize } from './snapshot-encode.ts';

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
    Uint32Array: NativeUint32Array,
    WeakMap: NativeWeakMap,
  } = globalThis;
  const call = Function.prototype.call;
  const bind = Function.prototype.bind;
  const uncurry = <T, A extends unknown[], R>(fn: (this: T, ...args: A) => R) =>
    bind.call(call, fn) as (self: T, ...args: A) => R;
  const TypedArrayPrototype = ObjectGetPrototypeOf(NativeUint8Array.prototype) as object;
  const slot = <R>(on: object, key: PropertyKey) =>
    uncurry(ObjectGetOwnPropertyDescriptor(on, key)?.get as (this: unknown) => R);
  const taSlot = <R>(key: PropertyKey) => slot<R>(TypedArrayPrototype, key);
  class NullArray<T> extends NativeArray<T> {}
  ObjectSetPrototypeOf(NullArray.prototype, null);
  ObjectFreeze(NullArray.prototype);
  const packMagic = new NativeUint8Array([0x52, 0x49, 0x46, 0x54, 0x59, 0x54, 0x50, 0x4c]); // RIFTYTPL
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
    ObjectFreeze,
    ObjectHasOwn,
    ObjectSetPrototypeOf,
    StringFromCharCode,
    TypeError: NativeTypeError,
    Uint8Array: NativeUint8Array,
    Uint16Array: NativeUint16Array,
    Uint32Array: NativeUint32Array,
    WeakMap: NativeWeakMap,
    arraySort: uncurry(
      NativeArray.prototype.sort as (
        this: string[],
        cmp: (a: string, b: string) => number,
      ) => string[],
    ),
    dvBuffer: slot<ArrayBufferLike>(NativeDataView.prototype, 'buffer'),
    dvByteOffset: slot<number>(NativeDataView.prototype, 'byteOffset'),
    dvGetFloat64: uncurry(NativeDataView.prototype.getFloat64),
    dvGetUint16: uncurry(NativeDataView.prototype.getUint16),
    dvGetUint32: uncurry(NativeDataView.prototype.getUint32),
    dvSetFloat64: uncurry(NativeDataView.prototype.setFloat64),
    dvSetUint16: uncurry(NativeDataView.prototype.setUint16),
    dvSetUint32: uncurry(NativeDataView.prototype.setUint32),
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
  /** The most a state's wire bytes and charges exceed its count (`layeredStateBudget`) by: one row a template entry. */
  readonly slack: number;
  /** The loader's analysis of the file whose bytes these are (this index's own view), if packed. */
  analysis(bytes: Uint8Array): ModuleAnalysis | undefined;
  /**
   * The UTF-8 encoded `EsmPlanRecord` JSON bytes of the file whose bytes these are (this index's
   * own view), if packed (pack v5). View into the immutable pack buffer; never hand to guest code.
   */
  esmPlanBytes(bytes: Uint8Array): Uint8Array | undefined;
}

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
  /** A file's: UTF-8 encoded `EsmPlanRecord` JSON bytes (`planEsmModule`). */
  readonly esmPlanBytes?: Uint8Array;
}

const PACK_VERSION = 5;
const MAX_U32 = 0xffff_ffff;
const DIR = 1;
const FILE = 2;
const LINK = 3;
/** Wire state header size (`STATE_HEAD` in `template-layer-encode.ts`): magic + version + blob length. */
const STATE_HEAD_BYTES = 16;
/** Wire layer row fixed size (`ROW` in `template-layer-encode.ts`): kind + two path lengths + four f64 times. */
const ROW_BYTES = 41;
/** magic + version + entry count + longest path + slack. */
const PACK_HEAD = 32;
/** kind + mode + path length + four f64 times + two f64 + analysis (off, units) + esmPlan (off, bytes). */
const PACK_RECORD = 71;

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

/** An array with no prototype: a guest's `Array.prototype` setters miss its stores. Not a `NullArray`: V8 13.6 writes its elements several times slower. */
const bare = <T>(): T[] => P.ObjectSetPrototypeOf([], null) as T[];

/** Edits from their flat record: written to a null-proto array (never reaches `Array.prototype` setters), then restored and frozen. */
function editsOf(flat: Readonly<Flat> | null): Edit[] | undefined {
  if (flat === null) return undefined;
  const out = bare<Edit>();
  for (let i = 0, n = 0; i < flat.length; n++) {
    const kind = flat[i++];
    const start = flat[i++];
    const end = flat[i++];
    const text = flat[i++];
    out[n] = P.ObjectFreeze(
      kind === 0
        ? { __proto__: null, start, end, text }
        : { __proto__: null, start, end, open: text, close: flat[i++], value: kind === 2 },
    ) as unknown as Edit;
  }
  P.ObjectSetPrototypeOf(out, P.ArrayPrototype);
  return P.ObjectFreeze(out) as Edit[];
}

/** {@link analysisText} read back: own properties only, deeply frozen so cached results cannot be poisoned. */
function analysisOf(text: string): ModuleAnalysis {
  const record = P.JSONParse(text) as ['' | 'cjs' | 'esm', [string, string] | null, Flat | null];
  const syntax = record[0];
  const helpers = record[1];
  const cjs =
    helpers === null
      ? undefined
      : P.ObjectFreeze({
          __proto__: null,
          helpers: P.ObjectFreeze(helpers),
          edits: editsOf(record[2]),
        });
  return P.ObjectFreeze({
    __proto__: null,
    syntax: syntax === '' ? undefined : syntax,
    cjs,
  }) as unknown as ModuleAnalysis;
}

const byPath = (x: PackEntry, y: PackEntry): number => cmpCodeUnits(x.path, y.path);
const sortEntries = P.arraySort as unknown as (
  list: PackEntry[],
  cmp: (x: PackEntry, y: PackEntry) => number,
) => PackEntry[];

/**
 * A template's pack (v5): magic, version, entry count, longest path, slack, then per entry kind,
 * mode, path (UTF-16 code units), four times, two numbers — a file's offset and size in the bytes
 * that follow the records, a link's offset and target units there (UTF-16), a directory's subtree
 * as {@link TemplateIndex.weight} needs it (entries, budget) — a file's analysis as offset and
 * units there ({@link analysisText}; 0 units: none), and its ESM plan as offset and UTF-8 byte
 * length there (0 bytes: none). Written in path order (UTF-16 code units): parents before their
 * children, each directory's names as {@link TemplateIndex.children} returns them.
 */
export function packTemplate(given: readonly PackEntry[]): Uint8Array {
  const entries = new P.NullArray<PackEntry>();
  if (given.length > MAX_U32) throw new P.TypeError('packTemplate: exceeds uint32 pack bounds');
  for (let i = 0; i < given.length; i++) entries[i] = given[i] as PackEntry;
  sortEntries(entries, byPath);

  let records = PACK_HEAD;
  let data = 0;
  let longest = 0;
  let slack = STATE_HEAD_BYTES + 4;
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
    const esmPlanLen =
      e.dir || e.link !== undefined || e.esmPlanBytes === undefined
        ? 0
        : P.taByteLength(e.esmPlanBytes);
    records += PACK_RECORD + 2 * e.path.length;
    if (!e.dir) data += size + 2 * (analyses[i] as string).length + esmPlanLen;
    longest = P.MathMax(longest, e.path.length);
    slack += ROW_BYTES - recordSize(0, null) + 2 * e.path.length;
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
    const esmPlan = e.dir || link !== undefined ? undefined : e.esmPlanBytes;
    const esmPlanLen = esmPlan === undefined ? 0 : P.taByteLength(esmPlan);
    const analysisOff = analysis.length === 0 ? 0 : at + own;
    const esmPlanOff = esmPlanLen === 0 ? 0 : at + own + 2 * analysis.length;
    if (
      e.path.length > MAX_U32 ||
      analysisOff > MAX_U32 ||
      analysis.length > MAX_U32 ||
      esmPlanOff > MAX_U32 ||
      esmPlanLen > MAX_U32
    )
      throw new P.TypeError('packTemplate: exceeds uint32 pack bounds');
    P.dvSetUint32(view, o, analysisOff, true);
    P.dvSetUint32(view, o + 4, analysis.length, true);
    P.dvSetUint32(view, o + 8, esmPlanOff, true);
    P.dvSetUint32(view, o + 12, esmPlanLen, true);
    o += 16;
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
    if (esmPlan !== undefined && esmPlanLen > 0) {
      P.u8Set(out, esmPlan, records + at);
      at += esmPlanLen;
    }
  }
  return out;
}

/** Fixed 8 KiB chunk scratch for {@link readUtf16}: never grows or pins large record buffers. */
const UTF16_CHUNK = 4096;
const utf16Scratch = new P.Uint16Array(UTF16_CHUNK);

/** UTF-16 code units (little-endian) at byte `o` of `view` as a string, in 4,096-unit chunks. */
export function readUtf16(view: DataView, o: number, units: number): string {
  if (units === 0) return '';
  // The view's bounds checked at both ends as `getUint16` would; then its bytes in fixed chunks.
  P.dvGetUint16(view, o, true);
  P.dvGetUint16(view, o + 2 * units - 2, true);
  const bytes = new P.Uint8Array(P.dvBuffer(view), P.dvByteOffset(view) + o, 2 * units);
  let s = '';
  for (let at = 0; at < units; at += UTF16_CHUNK) {
    const n = units - at < UTF16_CHUNK ? units - at : UTF16_CHUNK;
    for (let j = 0, bi = 2 * at; j < n; j++, bi += 2)
      utf16Scratch[j] = (bytes[bi] as number) | ((bytes[bi + 1] as number) << 8);
    // A view by the captured constructor (`subarray` reads the species).
    const part = (n === UTF16_CHUNK
      ? utf16Scratch
      : new P.Uint16Array(P.taBuffer(utf16Scratch), 0, n)) as unknown as number[];
    s += P.reflectApply(P.StringFromCharCode, undefined, part) as string;
  }
  return s;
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
  if (packLen < PACK_HEAD) throw new P.TypeError('templateIndex: truncated pack');
  const view = new P.DataView(packBuffer, packOffset, packLen);
  for (let i = 0; i < 8; i++)
    if (pack[i] !== P.packMagic[i]) throw new P.TypeError('templateIndex: not a template pack');
  if (P.dvGetUint32(view, 8, true) !== PACK_VERSION)
    throw new P.TypeError('templateIndex: pack version');
  const count = P.dvGetUint32(view, 12, true);
  if (count * PACK_RECORD > packLen - PACK_HEAD)
    throw new P.TypeError('templateIndex: truncated pack');
  const entries = new P.Map<string, TemplateEntry>();
  const kids = new P.Map<string, string[]>();
  const trees = new P.Map<string, { n: number; cost: number }>();
  const paths = bare<string>();
  const kinds = new P.Uint8Array(count);
  const modes = new P.Uint8Array(count * 2);
  const modeView = new P.DataView(P.taBuffer(modes), P.taByteOffset(modes), P.taByteLength(modes));
  const nums = new P.Float64Array(count * 6);
  // Each file's analysis (offset, units) and ESM plan (offset, bytes) in the data section.
  const records = new P.Uint32Array(count * 4);
  let o = PACK_HEAD;
  for (let n = 0; n < count; n++) {
    if (o + 7 > packLen) throw new P.TypeError('templateIndex: truncated pack');
    const kind = pack[o++] as number;
    if (kind !== DIR && kind !== FILE && kind !== LINK)
      throw new P.TypeError('templateIndex: unknown entry kind');
    kinds[n] = kind;
    P.dvSetUint16(modeView, n * 2, P.dvGetUint16(view, o, true), true);
    o += 2;
    const units = P.dvGetUint32(view, o, true);
    o += 4;
    if (2 * units > packLen - o) throw new P.TypeError('templateIndex: truncated pack');
    paths[n] = readUtf16(view, o, units);
    o += 2 * units;
    if (o + 64 > packLen) throw new P.TypeError('templateIndex: truncated pack');
    const ni = n * 6;
    nums[ni] = P.dvGetFloat64(view, o, true);
    nums[ni + 1] = P.dvGetFloat64(view, o + 8, true);
    nums[ni + 2] = P.dvGetFloat64(view, o + 16, true);
    nums[ni + 3] = P.dvGetFloat64(view, o + 24, true);
    o += 32;
    nums[ni + 4] = P.dvGetFloat64(view, o, true);
    nums[ni + 5] = P.dvGetFloat64(view, o + 8, true);
    const ri = n * 4;
    records[ri] = P.dvGetUint32(view, o + 16, true);
    records[ri + 1] = P.dvGetUint32(view, o + 20, true);
    records[ri + 2] = P.dvGetUint32(view, o + 24, true);
    records[ri + 3] = P.dvGetUint32(view, o + 28, true);
    o += 32;
  }
  const data = o;
  const dataLen = packLen - data;
  const empty = new P.Uint8Array(0);
  // A file's analysis / ESM plan by its bytes view: the embedder looks one up by the view its own read returns.
  const analyses = new P.WeakMap<Uint8Array, number>();
  const parsedAnalyses = new P.WeakMap<Uint8Array, ModuleAnalysis>();
  const esmPlans = new P.WeakMap<Uint8Array, number>();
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
    if (kind === FILE) {
      if (
        !P.NumberIsSafeInteger(a) ||
        !P.NumberIsSafeInteger(b) ||
        a < 0 ||
        b < 0 ||
        a + b > dataLen
      )
        throw new P.TypeError('templateIndex: corrupt file bounds');
    } else if (kind === LINK) {
      if (
        !P.NumberIsSafeInteger(a) ||
        !P.NumberIsSafeInteger(b) ||
        a < 0 ||
        b < 0 ||
        a + 2 * b > dataLen
      )
        throw new P.TypeError('templateIndex: corrupt link bounds');
    }
    const ri = i * 4;
    const analysisOff = records[ri] as number;
    const analysisUnits = records[ri + 1] as number;
    const esmPlanOff = records[ri + 2] as number;
    const esmPlanLen = records[ri + 3] as number;
    if (
      analysisOff > dataLen ||
      (analysisUnits > 0 && (kind !== FILE || analysisOff + 2 * analysisUnits > dataLen))
    )
      throw new P.TypeError('templateIndex: corrupt analysis bounds');
    if (
      esmPlanOff > dataLen ||
      (esmPlanLen > 0 && (kind !== FILE || esmPlanOff + esmPlanLen > dataLen))
    )
      throw new P.TypeError('templateIndex: corrupt esm plan bounds');
    const bytes = kind === FILE ? new P.Uint8Array(packBuffer, packOffset + data + a, b) : empty;
    if (analysisUnits > 0) P.weakMapSet(analyses, bytes, i);
    if (esmPlanLen > 0) P.weakMapSet(esmPlans, bytes, i);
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
      const cached = P.weakMapGet(parsedAnalyses, bytes);
      if (cached !== undefined) return cached;
      const i = P.weakMapGet(analyses, bytes);
      if (i === undefined) return undefined;
      const ri = i * 4;
      const found = analysisOf(
        readUtf16(view, data + (records[ri] as number), records[ri + 1] as number),
      );
      P.weakMapSet(parsedAnalyses, bytes, found);
      return found;
    },
    esmPlanBytes(bytes: Uint8Array) {
      const i = P.weakMapGet(esmPlans, bytes);
      if (i === undefined) return undefined;
      const ri = i * 4;
      return new P.Uint8Array(
        packBuffer,
        packOffset + data + (records[ri + 2] as number),
        records[ri + 3] as number,
      );
    },
  } as unknown as TemplateIndex;
}
