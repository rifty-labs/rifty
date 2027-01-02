/**
 * Guest FS snapshot, format v2 (ADR-0567; v2 adds modes and links, ADR-0596): a rifty FS ⇄ one
 * opaque byte string. Reads v1 (no modes: 0o644 / 0o755, no links).
 * The write/capture path lives in `./snapshot-encode.ts` (primordial-isolated); this module
 * re-exports it and holds the reader (`restoreFs`, `isCanonical`), which runs only before guest
 * code or in the consumer's Node realm. The reader trusts nothing the writer promises (ADR-0568 I7).
 */
import {
  CRC_BYTES,
  DEPTH_COST,
  DIR,
  END,
  ENTRY_COST,
  FILE,
  FsSnapshotError,
  HEADER,
  LINK,
  MAGIC,
  MAX_MODE,
  MAX_NAME_UNITS,
  MODE_BYTES,
  PATH_COST,
  type SnapshotFs,
  type SnapshotOptions,
  type SnapshotStat,
  type SnapshotTemplate,
  TARGET_HEAD,
  VERSION,
  checkOptions,
  crc32,
  entryCost,
  validTarget,
  validTime,
} from './snapshot-encode.ts';

export {
  BLOB_FRAME,
  type ExplicitNode,
  FsSnapshotError,
  type FsSnapshotErrorCode,
  type SnapshotFs,
  type SnapshotNode,
  type SnapshotOptions,
  type SnapshotStat,
  type SnapshotTemplate,
  entryCost,
  fileByteLength,
  nodeCharge,
  nodeSize,
  recordSize,
  snapshotBudget,
  snapshotFs,
  unrepresentable,
  validName,
  validTime,
} from './snapshot-encode.ts';

/** What rifty created before v2 kept modes (vfs `DEFAULT_FILE_MODE` / `DEFAULT_DIR_MODE`). */
const V1_FILE_MODE = 0o644;
const V1_DIR_MODE = 0o755;
/** npm writes a bin 0o755: a direct entry of a `node_modules/.bin` (the vfs replica reader's, E60). */
const v1Bin = (path: string) => path.slice(0, path.lastIndexOf('/')).endsWith('/node_modules/.bin');

const corrupt = (what: string, at: number): FsSnapshotError =>
  new FsSnapshotError('ERR_FS_SNAPSHOT_CORRUPT', `${what} at byte ${at}`);

interface Decoded {
  readonly kind: typeof DIR | typeof FILE | typeof LINK;
  readonly path: string;
  readonly stat: SnapshotStat;
  readonly mode: number;
  readonly target: string | null;
  readonly start: number;
  readonly end: number;
}

/** One linear pass over untrusted bytes; nothing an honest writer guarantees is assumed. */
function decode(bytes: Uint8Array, expected: SnapshotTemplate | null, maxBytes: number): Decoded[] {
  const length = bytes.byteLength;
  if (length < 8) throw corrupt('not a snapshot (too short)', 0);
  for (let i = 0; i < 8; i++) if (bytes[i] !== MAGIC[i]) throw corrupt('not a snapshot (magic)', i);
  if (length < 12) throw corrupt('truncated header', length);
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  const version = view.getUint32(8, true);
  // No version 0 was ever released: not a snapshot.
  if (version === 0) throw corrupt('format version 0', 8);
  if (version > VERSION)
    throw new FsSnapshotError(
      'ERR_FS_SNAPSHOT_VERSION',
      `format version ${version}, this reader reads versions 1 to ${VERSION}`,
    );
  if (length < HEADER + 1 + CRC_BYTES) throw corrupt('truncated', length);
  const body = length - CRC_BYTES;
  if (crc32(bytes, body) !== view.getUint32(body, true)) throw corrupt('checksum mismatch', body);
  let o = 12;
  const need = (n: number) => {
    if (n > body - o) throw corrupt('truncated record', o);
  };
  const text = (units: number): string => {
    need(2 * units);
    let s = '';
    const chunk: number[] = [];
    for (let i = 0; i < units; i++, o += 2) {
      chunk.push(view.getUint16(o, true));
      if (chunk.length === 4096) {
        s += String.fromCharCode(...chunk);
        chunk.length = 0;
      }
    }
    return s + String.fromCharCode(...chunk);
  };
  const u16 = (): number => {
    need(2);
    o += 2;
    return view.getUint16(o - 2, true);
  };
  const flag = bytes[o++];
  let template: SnapshotTemplate | null = null;
  if (flag === 1) {
    const id = text(u16());
    template = { id, version: text(u16()) };
  } else if (flag !== 0) throw corrupt('bad template flag', o - 1);
  // The open directories of the pre-order walk, each with its last child name:
  // parent and order checks without a Map keyed by guest strings.
  const open: { path: string; last: string | null }[] = [];
  // Each entry costs memory and time beyond its bytes: per entry, per path unit
  // and per level, all charged before anything is written.
  let charges = 0;
  const charge = (cost: number, at: number) => {
    charges += cost;
    if (length + charges > maxBytes)
      throw new FsSnapshotError(
        'ERR_FS_SNAPSHOT_TOO_LARGE',
        `the snapshot needs more than maxBytes ${maxBytes} (bytes + ${ENTRY_COST} per entry + ${PATH_COST} per path code unit + ${DEPTH_COST} per level of depth) at byte ${at}`,
      );
  };
  const out: Decoded[] = [];
  for (;;) {
    need(1);
    const at = o;
    const kind = bytes[o++] as number;
    if (kind === END) break;
    if (kind !== DIR && kind !== FILE && (kind !== LINK || version < 2))
      throw corrupt('unknown entry kind', at);
    need(4);
    const units = view.getUint32(o, true);
    o += 4;
    // Charge the entry and its path before the path is decoded or split: a
    // record the budget refuses allocates nothing (depth is charged once known).
    need(2 * units);
    charge(entryCost(units, 0), at);
    const path = text(units);
    if (out.length === 0) {
      if (path !== '/' || kind !== DIR)
        throw corrupt('the first entry is not the root directory', at);
    } else {
      if (!isCanonical(path)) throw corrupt('non-canonical path', at);
      const cut = path.lastIndexOf('/');
      const parent = cut === 0 ? '/' : path.slice(0, cut);
      while (open.length > 0 && (open[open.length - 1] as { path: string }).path !== parent)
        open.pop();
      const frame = open[open.length - 1];
      if (frame === undefined) throw corrupt('entry outside its parent directory', at);
      const name = path.slice(cut + 1);
      // Strictly increasing names per directory: duplicates and disorder alike.
      if (frame.last !== null && !(name > frame.last))
        throw corrupt('duplicate or out-of-order name', at);
      frame.last = name;
      charge(DEPTH_COST * open.length, at);
    }
    need(32);
    const times: number[] = [];
    for (let i = 0; i < 4; i++, o += 8) {
      const t = view.getFloat64(o, true);
      if (!validTime(t)) throw corrupt('time outside the Date range', o);
      times.push(t);
    }
    let mode = kind === DIR ? V1_DIR_MODE : kind === FILE && v1Bin(path) ? 0o755 : V1_FILE_MODE;
    let target: string | null = null;
    if (kind === LINK) {
      need(TARGET_HEAD);
      const targetUnits = view.getUint32(o, true);
      o += TARGET_HEAD;
      // Charged before it is decoded, as a path.
      need(2 * targetUnits);
      charge(PATH_COST * targetUnits, at);
      target = text(targetUnits);
      if (!validTarget(target)) throw corrupt('a link target empty or holding NUL', at);
    } else if (version >= 2) {
      need(MODE_BYTES);
      mode = view.getUint16(o, true);
      if (mode > MAX_MODE) throw corrupt('bad mode', o);
      o += MODE_BYTES;
    }
    let start = 0;
    let end = 0;
    if (kind === FILE) {
      need(8);
      const size = view.getFloat64(o, true);
      // −0 would restore as +0: a blob the writer never makes, refused for byte-exact determinism.
      if (!Number.isSafeInteger(size) || size < 0 || Object.is(size, -0))
        throw corrupt('bad file size', o);
      o += 8;
      // A size past the end leaves `o` past it: the next read or the end check refuses.
      start = o;
      o += size;
      end = o;
    }
    if (kind === DIR) open.push({ path, last: null });
    const [mtimeMs, atimeMs, ctimeMs, birthtimeMs] = times as [number, number, number, number];
    const stat = { mtimeMs, atimeMs, ctimeMs, birthtimeMs };
    out.push({ kind, path, stat, mode, target, start, end });
  }
  if (out.length === 0) throw corrupt('no root entry', o - 1);
  if (o !== body) throw corrupt('bytes after the end marker', o);
  const same =
    template === null || expected === null
      ? template === expected
      : template.id === expected.id && template.version === expected.version;
  if (!same)
    throw new FsSnapshotError(
      'ERR_FS_SNAPSHOT_TEMPLATE',
      'the snapshot belongs to another template',
    );
  return out;
}

/** Absolute, not `/`, no empty / `.` / `..` / overlong segment, no NUL. */
export function isCanonical(path: string): boolean {
  if (path.length < 2 || path.charCodeAt(0) !== 0x2f || path.includes('\0')) return false;
  for (const segment of path.slice(1).split('/'))
    if (segment === '' || segment === '.' || segment === '..' || segment.length > MAX_NAME_UNITS)
      return false;
  return true;
}

/**
 * Replace the whole tree of `fs` with the blob's. Validates every byte first:
 * a refused blob leaves `fs` as it was (ADR-0567 §5–§6).
 */
export function restoreFs(fs: SnapshotFs, bytes: Uint8Array, options: SnapshotOptions): void {
  const { template, maxBytes } = checkOptions(options);
  // Any realm's Uint8Array (a Buffer included): the tag, not `instanceof`.
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== '[object Uint8Array]')
    throw new TypeError('restoreFs bytes must be a Uint8Array');
  if (bytes.byteLength > maxBytes)
    throw new FsSnapshotError(
      'ERR_FS_SNAPSHOT_TOO_LARGE',
      `${bytes.byteLength} bytes > maxBytes ${maxBytes}`,
    );
  const entries = decode(bytes, template, maxBytes);
  // From here the old tree is going: a failure (memory) leaves `fs` partial.
  try {
    for (const { name } of fs.readdirSync('/'))
      fs.rmSync(`/${name}`, { recursive: true, force: true });
    fs.chmodSync('/', (entries[0] as Decoded).mode);
    for (let i = 1; i < entries.length; i++) {
      const { kind, path, mode, target, start, end } = entries[i] as Decoded;
      if (kind === DIR) fs.mkdirSync(path, { recursive: false, mode });
      else if (kind === LINK) fs.symlinkSync(target as string, path);
      else {
        // An owned copy (`Buffer#slice` would be a view): a view pins the whole blob.
        const data = new Uint8Array(end - start);
        data.set(bytes.subarray(start, end));
        fs.writeFileSync(path, data, mode);
      }
    }
    for (const { path, stat } of entries) fs.restoreStatSync(path, stat);
  } catch {
    throw new FsSnapshotError(
      'ERR_FS_SNAPSHOT_INCOMPLETE',
      'restore failed while writing: the FS is partial and must be discarded',
    );
  }
}
