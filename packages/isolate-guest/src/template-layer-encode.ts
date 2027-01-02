/**
 * Primordial-isolated template layer wire-state writer (ADR-0572 §1, §5, ADR-0626):
 * everything reachable during sandbox end-state capture over a template. Every builtin constructor,
 * method, and internal-slot getter is captured at module load; no species-sensitive methods
 * (`subarray`, `slice`) or prototype walks (`isPrototypeOf`) are used.
 *
 * Checked statically by `tools/checks/primordials-only.mjs`. Pack v5 encoding and indexing live in
 * `./template-pack.ts` (also primordial-isolated) and are re-exported here.
 */
import {
  BLOB_FRAME,
  type ExplicitNode,
  FlatEntries,
  FsSnapshotError,
  type SnapshotFs,
  encodeFlat,
  entryCost,
  isAllocationRangeError,
  nodeCharge,
  nodeSize,
  readOption,
  snapshotTypeError,
  unrepresentable,
  validName,
  validTime,
} from './snapshot-encode.ts';
import type { EntryTimes, TemplateIndex } from './template-pack.ts';

export {
  type EntryTimes,
  type PackEntry,
  type TemplateEntry,
  type TemplateIndex,
  packTemplate,
  readUtf16,
  templateIndex,
} from './template-pack.ts';

function capturePrimordials() {
  const {
    Array: NativeArray,
    DataView: NativeDataView,
    Float64Array: NativeFloat64Array,
    Number: { isSafeInteger: NumberIsSafeInteger },
    Object: {
      freeze: ObjectFreeze,
      getOwnPropertyDescriptor: ObjectGetOwnPropertyDescriptor,
      getPrototypeOf: ObjectGetPrototypeOf,
      setPrototypeOf: ObjectSetPrototypeOf,
    },
    Uint8Array: NativeUint8Array,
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
  const stateMagic = new NativeUint8Array([0x52, 0x49, 0x46, 0x54, 0x59, 0x4c, 0x59, 0x52]); // RIFTYLYR
  return {
    DataView: NativeDataView,
    Float64Array: NativeFloat64Array,
    NullArray,
    NumberIsSafeInteger,
    ObjectFreeze,
    ObjectSetPrototypeOf,
    Uint8Array: NativeUint8Array,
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
    stateMagic,
    strCharCodeAt: uncurry(String.prototype.charCodeAt),
    strLastIndexOf: uncurry(String.prototype.lastIndexOf),
    strSlice: uncurry(String.prototype.slice),
    taBuffer: taSlot<ArrayBufferLike>('buffer'),
    taByteLength: taSlot<number>('byteLength'),
    taByteOffset: taSlot<number>('byteOffset'),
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
export const LAZY = 1;
export const REF = 2;
/** magic + version + blob length. */
export const STATE_HEAD = 16;
/** kind + two path lengths + four f64 times. */
const ROW = 41;

const isRow = (n: DescribedNode): n is LayerRow => n.kind === 'lazy' || n.kind === 'ref';
const nameOf = (p: string): string => P.strSlice(p, P.strLastIndexOf(p, '/') + 1);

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
