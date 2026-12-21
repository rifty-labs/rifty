/**
 * A sandbox template as one immutable layer (ADR-0572 §1, §5): the template pack (its index and
 * file bytes in one buffer, built once by the consumer, copied once into each run's isolate) and
 * the state of a `LayeredFsSync` on the consumer ↔ worker wire — an ADR-0567 blob of its
 * explicit nodes and a row per node untouched from its template entry. The pack is v3 (a file's
 * loader analysis, ADR-0572 Corrections 2026-12-21), the state v2 (modes and links, ADR-0596); both
 * live in one process, never kept, so neither reads an older one. Pure JS (`Uint8Array`,
 * `DataView`, `Map`, `String.fromCharCode`), so it runs in the bare isolate and in the consumer.
 * The reader trusts no state: one taken after guest code ran comes from the guest's realm.
 */
import type { ModuleAnalysis } from '@riftydev/runtime-js/internal/module-analysis';
import {
  BLOB_FRAME,
  type Entry,
  type ExplicitNode,
  FsSnapshotError,
  type SnapshotFs,
  type SnapshotStat,
  encode,
  entryCost,
  entryOf,
  isCanonical,
  nodeCharge,
  nodeSize,
  recordSize,
  restoreFs,
  unrepresentable,
  validName,
  validTime,
} from './snapshot.ts';

/**
 * vfs's `TemplateIndex` / `LayerRow` / `DescribedNode` / `LayeredFsSync`, structurally (as
 * `SnapshotFs` is `MemoryFsSync`'s): the published entry carries no `@riftydev/vfs` import; the
 * caller hands in the class ({@link LayeredClasses}).
 */
type EntryTimes = SnapshotStat;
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

const PACK_MAGIC = [0x52, 0x49, 0x46, 0x54, 0x59, 0x54, 0x50, 0x4c]; // RIFTYTPL
const STATE_MAGIC = [0x52, 0x49, 0x46, 0x54, 0x59, 0x4c, 0x59, 0x52]; // RIFTYLYR
const PACK_VERSION = 3;
const VERSION = 2;
const DIR = 1;
const FILE = 2;
const LINK = 3;
const LAZY = 1;
const REF = 2;
/** magic + version + blob length. */
const STATE_HEAD = 16;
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
const times4 = (t: EntryTimes): number[] => [t.mtimeMs, t.atimeMs, t.ctimeMs, t.birthtimeMs];

const parentOf = (p: string): string => p.slice(0, p.lastIndexOf('/')) || '/';
const nameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

function depthOf(p: string): number {
  if (p === '/') return 0;
  let n = 0;
  for (let at = p.indexOf('/'); at !== -1; at = p.indexOf('/', at + 1)) n++;
  return n;
}
/** What one entry adds to a snapshot's budget (ADR-0567 §7); `size` null: a directory or a link. */
const ownCost = (path: string, size: number | null, link?: string): number =>
  recordSize(path.length, size, link) + entryCost(path.length, depthOf(path), link);

/**
 * A file's analysis as packed text (UTF-16): a JSON array of the syntax (`''` none), the helper
 * names, the import edits and the function edits (each `null` none; an edit as start, end, text).
 */
function analysisText(a: ModuleAnalysis | undefined): string {
  if (a === undefined) return '';
  const edits = (list: readonly { start: number; end: number; text: string }[] | undefined) =>
    list === undefined ? null : list.flatMap((e) => [e.start, e.end, e.text]);
  const { cjs } = a;
  return JSON.stringify([
    a.syntax ?? '',
    cjs === undefined ? null : cjs.helpers,
    edits(cjs?.imports),
    edits(cjs?.functions),
  ]);
}

// Captured at load, as {@link recordText}'s.
const jsonParse = JSON.parse;
const defineProperty = Object.defineProperty;
type Edits = { start: number; end: number; text: string }[];
const editsOf = (flat: readonly (number | string)[] | null): Edits | undefined => {
  if (flat === null) return undefined;
  const out: Edits = [];
  // Defined, not assigned: an assignment to a missing index calls a setter on `Array.prototype`.
  for (let i = 0; i < flat.length; i += 3)
    defineProperty(out, i / 3, {
      __proto__: null,
      value: { start: flat[i] as number, end: flat[i + 1] as number, text: flat[i + 2] as string },
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  return out;
};
/**
 * {@link analysisText} read back: own properties only (a guest's `Object.prototype` adds none), no
 * intrinsic read past load (no destructuring, no `push`, no array hole or assignment).
 */
function analysisOf(text: string): ModuleAnalysis {
  const record = jsonParse(text) as [
    '' | 'cjs' | 'esm',
    string[] | null,
    (number | string)[] | null,
    (number | string)[] | null,
  ];
  const syntax = record[0];
  const helpers = record[1];
  const imports = record[2];
  const functions = record[3];
  return {
    __proto__: null,
    syntax: syntax === '' ? undefined : syntax,
    cjs:
      helpers === null
        ? undefined
        : { __proto__: null, helpers, imports: editsOf(imports), functions: editsOf(functions) },
  } as ModuleAnalysis;
}

/**
 * A template's pack: magic, version, entry count, longest path, slack, then per entry kind, mode,
 * path (UTF-16 code units), four times, two numbers — a file's offset and size in the bytes that
 * follow the records, a link's offset and target units there (UTF-16), a directory's subtree as
 * {@link TemplateIndex.weight} needs it (entries, budget) — and a file's analysis as offset and
 * units there ({@link analysisText}; 0 units: none). Written in path order (UTF-16 code units): parents
 * before their children, each directory's names sorted as {@link TemplateIndex.children} returns them.
 */
export function packTemplate(given: readonly PackEntry[]): Uint8Array {
  const entries = [...given].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  let records = PACK_HEAD;
  let data = 0;
  let longest = 0;
  let slack = STATE_HEAD + 4;
  const trees = new Map<string, { n: number; cost: number }>();
  // One parent string per entry: a long path is hashed once, not at each lookup.
  const ups = entries.map((e) => parentOf(e.path));
  const analyses = entries.map((e) => analysisText(e.analysis));
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as PackEntry;
    const size = e.link === undefined ? (e.bytes?.byteLength ?? 0) : 2 * e.link.length;
    records += PACK_RECORD + 2 * e.path.length;
    if (!e.dir) data += size + 2 * (analyses[i] as string).length;
    longest = Math.max(longest, e.path.length);
    slack += ROW - recordSize(0, null) + 2 * e.path.length;
    const own = trees.get(e.path) ?? { n: 0, cost: 0 };
    own.n += 1;
    own.cost += ownCost(e.path, e.dir || e.link !== undefined ? null : size, e.link);
    trees.set(e.path, own);
    if (e.path === '/') continue;
    const parent = ups[i] as string;
    const up = trees.get(parent) ?? { n: 0, cost: 0 };
    up.n += own.n;
    up.cost += own.cost;
    trees.set(parent, up);
  }
  const out = new Uint8Array(records + data);
  const view = new DataView(out.buffer);
  out.set(PACK_MAGIC, 0);
  view.setUint32(8, PACK_VERSION, true);
  view.setUint32(12, entries.length, true);
  view.setFloat64(16, longest, true);
  view.setFloat64(24, slack, true);
  let o = PACK_HEAD;
  let at = 0;
  // Where each written path's units start: a child's copies its parent's, then adds its name.
  const written = new Map<string, number>();
  for (const [n, e] of entries.entries()) {
    out[o++] = e.dir ? DIR : e.link === undefined ? FILE : LINK;
    view.setUint16(o, e.mode ?? (e.dir ? 0o755 : 0o644), true);
    o += 2;
    view.setUint32(o, e.path.length, true);
    o += 4;
    const parent = ups[n] as string;
    const from = written.get(parent);
    let i = 0;
    if (from !== undefined && e.path !== '/' && e.path.startsWith(parent)) {
      out.copyWithin(o, from, from + 2 * parent.length);
      i = parent.length;
    }
    written.set(e.path, o);
    for (o += 2 * i; i < e.path.length; i++, o += 2) view.setUint16(o, e.path.charCodeAt(i), true);
    for (const t of times4(e.times)) {
      view.setFloat64(o, t, true);
      o += 8;
    }
    const tree = trees.get(e.path) as { n: number; cost: number };
    const bytes = e.bytes ?? new Uint8Array(0);
    const link = e.link;
    view.setFloat64(o, e.dir ? tree.n : at, true);
    view.setFloat64(o + 8, e.dir ? tree.cost : (link?.length ?? bytes.byteLength), true);
    o += 16;
    if (link === undefined) {
      out.set(bytes, records + at);
      at += bytes.byteLength;
    } else
      for (let i = 0; i < link.length; i++, at += 2)
        view.setUint16(records + at, link.charCodeAt(i), true);
    const analysis = analyses[n] as string;
    view.setUint32(o, analysis.length === 0 ? 0 : at, true);
    view.setUint32(o + 4, analysis.length, true);
    o += 8;
    for (let i = 0; i < analysis.length; i++, at += 2)
      view.setUint16(records + at, analysis.charCodeAt(i), true);
  }
  return out;
}

// Captured at load: a record is read lazily, while the guest runs (its globals may be replaced by then).
const fromCharCode = String.fromCharCode;
const apply = Reflect.apply;
const weakMapGet = WeakMap.prototype.get;
const ArrayCtor = Array;

/** Little-endian UTF-16 code units at `o` as a string, in chunks (no spread of a long path). */
function text(bytes: Uint8Array, o: number, units: number): string {
  let s = '';
  for (let from = 0; from < units; from += 4096) {
    const chunk = new ArrayCtor<number>(units - from < 4096 ? units - from : 4096);
    for (let i = 0, at = o + 2 * from; i < chunk.length; i++, at += 2)
      chunk[i] = (bytes[at] as number) | ((bytes[at + 1] as number) << 8);
    s += apply(fromCharCode, null, chunk) as string;
  }
  return s;
}

/** {@link text} of a record: a unit at a time, no array (its holes and writes reach `Array.prototype`). */
function recordText(bytes: Uint8Array, o: number, units: number): string {
  let s = '';
  for (let at = o, end = o + 2 * units; at < end; at += 2)
    s += fromCharCode((bytes[at] as number) | ((bytes[at + 1] as number) << 8));
  return s;
}

/**
 * The index of a pack its own consumer built. File bytes are views into `pack`: a copy would hold
 * every template twice, and a typed array cannot be frozen. Nothing hands one out: a host op returns
 * a copy, the guest's `fs` too, and an isolate has its own pack.
 */
export function templateIndex(pack: Uint8Array): TemplateIndex {
  const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
  for (let i = 0; i < 8; i++)
    if (pack[i] !== PACK_MAGIC[i]) throw new TypeError('templateIndex: not a template pack');
  if (view.getUint32(8, true) !== PACK_VERSION) throw new TypeError('templateIndex: pack version');
  const count = view.getUint32(12, true);
  const entries = new Map<string, TemplateEntry>();
  const kids = new Map<string, string[]>();
  const trees = new Map<string, { n: number; cost: number }>();
  // Where the bytes after the records start: a first walk over the path lengths.
  let data = PACK_HEAD;
  for (let n = 0; n < count; n++) data += PACK_RECORD + 2 * view.getUint32(data + 3, true);
  const empty = new Uint8Array(0);
  // A file's analysis by its bytes view: the loader is handed the view a read returns.
  const analyses = new WeakMap<Uint8Array, readonly [number, number]>();
  let o = PACK_HEAD;
  for (let n = 0; n < count; n++) {
    const kind = pack[o] as number;
    const mode = view.getUint16(o + 1, true);
    const units = view.getUint32(o + 3, true);
    const path = text(pack, o + 7, units);
    o += 7 + 2 * units;
    const times = {
      mtimeMs: view.getFloat64(o, true),
      atimeMs: view.getFloat64(o + 8, true),
      ctimeMs: view.getFloat64(o + 16, true),
      birthtimeMs: view.getFloat64(o + 24, true),
    };
    const a = view.getFloat64(o + 32, true);
    const b = view.getFloat64(o + 40, true);
    const at = view.getUint32(o + 48, true);
    const analysisUnits = view.getUint32(o + 52, true);
    o += 56;
    const dir = kind === DIR;
    const bytes = kind === FILE ? pack.subarray(data + a, data + a + b) : empty;
    entries.set(
      path,
      kind === LINK
        ? { dir, bytes, mode: 0o777, link: text(pack, data + a, b), ...times }
        : { dir, bytes, mode, ...times },
    );
    if (analysisUnits > 0) analyses.set(bytes, [at, analysisUnits]);
    if (dir) {
      trees.set(path, { n: a, cost: b });
      if (!kids.has(path)) kids.set(path, []);
    }
    if (path === '/') continue;
    const parent = parentOf(path);
    let list = kids.get(parent);
    if (list === undefined) {
      list = [];
      kids.set(parent, list);
    }
    // Sorted already: `packTemplate` writes entries in path order.
    list.push(nameOf(path));
  }
  const none: readonly string[] = [];
  return {
    get: (p) => entries.get(p),
    children: (p) => kids.get(p) ?? none,
    weight(origin, path) {
      const tree = trees.get(origin);
      // Every path in it changes by the same prefix: what each entry there costs more or less.
      const moved = ownCost(path, null) - ownCost(origin, null);
      if (tree !== undefined) return tree.cost + tree.n * moved;
      const e = entries.get(origin) as TemplateEntry;
      return ownCost(path, e.link === undefined ? e.bytes.byteLength : null, e.link);
    },
    longest: view.getFloat64(16, true),
    slack: view.getFloat64(24, true),
    analysis(bytes) {
      const where = apply(weakMapGet, analyses, [bytes]) as readonly [number, number] | undefined;
      return where === undefined
        ? undefined
        : analysisOf(recordText(pack, data + where[0], where[1]));
    },
  };
}

const tooLarge = (maxBytes: number): FsSnapshotError =>
  new FsSnapshotError(
    'ERR_FS_SNAPSHOT_TOO_LARGE',
    `the state needs more than maxBytes ${maxBytes} (bytes + 384 per entry or row + 8 per path code unit + 80 per level of depth)`,
  );

/** The state in describe order and its wire size; its bytes + a charge per node and row over `maxBytes` is refused as it is met. */
function collect(fs: DescribableFs, maxBytes: number): { nodes: DescribedNode[]; size: number } {
  const nodes: DescribedNode[] = [];
  let size = STATE_HEAD + BLOB_FRAME + 4;
  let charges = 0;
  fs.describe((n, depth) => {
    nodes.push(n);
    if (isRow(n)) {
      size += ROW + 2 * (n.path.length + n.origin.length);
      charges += entryCost(n.path.length, depth);
    } else {
      size += nodeSize(n);
      charges += nodeCharge(n, depth);
    }
    if (size + charges > maxBytes) throw tooLarge(maxBytes);
  });
  return { nodes, size };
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

/**
 * `fs`'s state as wire bytes, written in place: one buffer of exactly its size. Over `maxBytes`
 * (its bytes + a charge per node and row) refused first; what the reader refuses is refused here.
 */
export function writeLayeredState(fs: DescribableFs, options: { maxBytes: number }): Uint8Array {
  const { nodes, size } = collect(fs, options.maxBytes);
  const entries: Entry[] = [];
  const rows: LayerRow[] = [];
  let blobSize = BLOB_FRAME;
  for (const n of nodes) {
    if (n.path !== '/' && !validName(nameOf(n.path)))
      throw unrepresentable("a name that is empty, '.', '..', holds '/' or NUL, or is too long");
    if (isRow(n)) {
      rows.push(n);
      continue;
    }
    blobSize += nodeSize(n);
    entries.push(entryOf(n));
  }
  let out: Uint8Array;
  try {
    out = new Uint8Array(size);
  } catch (error) {
    // An allocation the isolate's memory limit refused: a refusal, not a crash (as `snapshotFs`).
    if (error instanceof RangeError) throw tooLarge(options.maxBytes);
    throw error;
  }
  const view = new DataView(out.buffer);
  out.set(STATE_MAGIC, 0);
  view.setUint32(8, VERSION, true);
  view.setUint32(12, blobSize, true);
  encode(entries, null, out.subarray(STATE_HEAD, STATE_HEAD + blobSize));
  let o = STATE_HEAD + blobSize;
  view.setUint32(o, rows.length, true);
  o += 4;
  const units = (t: string): void => {
    view.setUint32(o, t.length, true);
    o += 4;
    for (let i = 0; i < t.length; i++, o += 2) view.setUint16(o, t.charCodeAt(i), true);
  };
  for (const r of rows) {
    out[o++] = r.kind === 'lazy' ? LAZY : REF;
    units(r.path);
    units(r.origin);
    for (const t of times4(r.times)) {
      view.setFloat64(o, t, true);
      o += 8;
    }
  }
  return out;
}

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
  if (length > maxBytes + index.slack) throw tooLarge(maxBytes);
  if (length < STATE_HEAD + 4) throw corrupt('truncated', length);
  for (let i = 0; i < 8; i++)
    if (bytes[i] !== STATE_MAGIC[i]) throw corrupt('not a state (magic)', i);
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  if (view.getUint32(8, true) !== VERSION)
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
    return text(bytes, o - 2 * n, n);
  };
  for (let n = 0; n < count; n++) {
    const at = o;
    need(1);
    const kind = bytes[o++];
    if (kind !== LAZY && kind !== REF) throw corrupt('unknown row kind', at);
    const pathUnits = units();
    if (counted + recordSize(pathUnits, null) + entryCost(pathUnits, 0) > maxBytes)
      throw tooLarge(maxBytes);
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
    if (counted > maxBytes) throw tooLarge(maxBytes);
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
