/**
 * A sandbox template as one immutable layer (ADR-0572 §1, §5): the write/capture path and template
 * pack/index live in `./template-layer-encode.ts` (primordial-isolated); this module re-exports
 * them and holds the wire-state reader (`readLayeredState`, `decodeLayeredState`), which runs only
 * before guest code or in the consumer's Node realm. The reader trusts no state (ADR-0568 I7).
 */
import {
  FsSnapshotError,
  type SnapshotFs,
  entryCost,
  isCanonical,
  recordSize,
  restoreFs,
  validTime,
} from './snapshot.ts';
import {
  type EntryTimes,
  type ExplicitFs,
  LAYER_VERSION,
  LAZY,
  type LayerRow,
  type LayeredClasses,
  REF,
  STATE_HEAD,
  STATE_MAGIC,
  type TemplateIndex,
  layerTooLarge,
  readUtf16,
} from './template-layer-encode.ts';

export {
  type DescribableFs,
  type DescribedNode,
  type ExplicitFs,
  type LayerRow,
  type LayeredClasses,
  type PackEntry,
  type TemplateEntry,
  type TemplateIndex,
  layeredStateBudget,
  packTemplate,
  templateIndex,
  writeLayeredState,
} from './template-layer-encode.ts';

const times4 = (t: EntryTimes): number[] => [t.mtimeMs, t.atimeMs, t.ctimeMs, t.birthtimeMs];

const corrupt = (what: string, at: number): FsSnapshotError =>
  new FsSnapshotError('ERR_FS_SNAPSHOT_CORRUPT', `${what} at byte ${at}`);

/**
 * The parts of untrusted state bytes, validated (ADR-0572 §5): each row canonical, naming a template
 * entry of its kind with that entry's times; the blob by the codec (ADR-0567 §5). `maxBytes` bounds
 * the count ({@link layeredStateBudget}) and, with the index's `slack`, the bytes. One rule:
 * nothing is decoded before it is counted — a path's units as a row's charge before its text is
 * read, an origin no longer than the template's longest path, then the row as what it stands for,
 * and the blob within what the rows leave — so a refused state costs a pass over its bytes.
 */
export function readLayeredState(
  { MemoryFsSync }: Pick<LayeredClasses<unknown>, 'MemoryFsSync'>,
  index: TemplateIndex,
  bytes: Uint8Array,
  options: { maxBytes: number },
): { entries: SnapshotFs & ExplicitFs; rows: LayerRow[] } {
  const { maxBytes } = options;
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== '[object Uint8Array]')
    throw new TypeError('the state must be a Uint8Array');
  const length = bytes.byteLength;
  if (length > maxBytes + index.slack) throw layerTooLarge(maxBytes);
  if (length < STATE_HEAD + 4) throw corrupt('truncated', length);
  for (let i = 0; i < 8; i++)
    if (bytes[i] !== STATE_MAGIC[i]) throw corrupt('not a state (magic)', i);
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  if (view.getUint32(8, true) !== LAYER_VERSION)
    throw new FsSnapshotError('ERR_FS_SNAPSHOT_VERSION', 'state format version');
  const blobLength = view.getUint32(12, true);
  if (blobLength > length - STATE_HEAD - 4) throw corrupt('truncated blob', STATE_HEAD);
  let o = STATE_HEAD + blobLength;
  const count = view.getUint32(o, true);
  o += 4;
  const rows: LayerRow[] = [];
  const origins = new Set<string>();
  let counted = blobLength;
  const need = (n: number): void => {
    if (n > length - o) throw corrupt('truncated row', o);
  };
  const units = (): number => {
    need(4);
    o += 4;
    const n = view.getUint32(o - 4, true);
    need(2 * n);
    return n;
  };
  const string = (n: number): string => {
    o += 2 * n;
    return readUtf16(bytes, o - 2 * n, n);
  };
  for (let n = 0; n < count; n++) {
    const at = o;
    need(1);
    const kind = bytes[o++];
    if (kind !== LAZY && kind !== REF) throw corrupt('unknown row kind', at);
    const pathUnits = units();
    if (counted + recordSize(pathUnits, null) + entryCost(pathUnits, 0) > maxBytes)
      throw layerTooLarge(maxBytes);
    const path = string(pathUnits);
    const originUnits = units();
    if (originUnits > index.longest) throw corrupt('an origin longer than any template path', at);
    const origin = string(originUnits);
    if (!isCanonical(path) || !isCanonical(origin)) throw corrupt('non-canonical row path', at);
    need(32);
    const t: number[] = [];
    for (let i = 0; i < 4; i++, o += 8) {
      const v = view.getFloat64(o, true);
      if (!validTime(v)) throw corrupt('time outside the Date range', o);
      t.push(v);
    }
    const [mtimeMs, atimeMs, ctimeMs, birthtimeMs] = t as [number, number, number, number];
    const times = { mtimeMs, atimeMs, ctimeMs, birthtimeMs };
    const e = index.get(origin);
    if (
      e === undefined ||
      e.link !== undefined ||
      e.dir !== (kind === LAZY) ||
      times4(e).some((v, i) => v !== t[i])
    )
      throw corrupt('a row that names no template entry of its kind', at);
    // One row a template entry: what the count admits the writer can write (the index's `slack`).
    if (origins.has(origin)) throw corrupt('a second row of one template entry', at);
    origins.add(origin);
    counted += index.weight(origin, path);
    if (counted > maxBytes) throw layerTooLarge(maxBytes);
    rows.push({ kind: kind === LAZY ? 'lazy' : 'ref', path, origin, times });
  }
  if (o !== length) throw corrupt('bytes after the rows', o);
  const entries = new MemoryFsSync();
  restoreFs(entries, bytes.subarray(STATE_HEAD, STATE_HEAD + blobLength), {
    template: null,
    maxBytes: maxBytes - (counted - blobLength),
  });
  return { entries, rows };
}

/** Untrusted state bytes as a sandbox over `index`: {@link readLayeredState}, each row in its place. */
export function decodeLayeredState<L>(
  classes: LayeredClasses<L>,
  index: TemplateIndex,
  bytes: Uint8Array,
  options: { maxBytes: number },
): L {
  const { entries, rows } = readLayeredState(classes, index, bytes, options);
  const fs = classes.LayeredFsSync.fromWire(index, entries, rows);
  if (fs === null) throw corrupt('a row with no place in the state', 0);
  return fs;
}
