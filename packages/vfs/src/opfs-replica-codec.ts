import { NotImplementedError } from './errors.ts';
import { hostDigest } from './host-bytes.ts';
import { OpfsPreloadError } from './opfs-preload.ts';
import type { ReplicaImage, ReplicaRecord } from './opfs-replica-types.ts';
import { dirnameNormalized, normalizeAbsolute } from './path.ts';
import { DEFAULT_DIR_MODE, DEFAULT_FILE_MODE, PERMISSION_BITS } from './stat-metadata.ts';
import { takeTurns } from './turns.ts';

/** At load: a program may put its own in its place, whose callbacks end with it (ADR-0697). */
const HostPromise = Promise;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const MAGIC = encoder.encode('RIFTYRP1');
const DIGEST = /^[a-f0-9]{64}$/;

export class ReplicaCorruptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplicaCorruptionError';
  }
}

function corrupt(message: string): never {
  throw new ReplicaCorruptionError(message);
}

function unsupported(feature: string): never {
  throw new OpfsPreloadError(new NotImplementedError(`opfs.replica.${feature}`));
}

export async function replicaDigest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return [...new Uint8Array(await hostDigest('SHA-256', bytes))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    corrupt('Expected a replica object');
  return value as Record<string, unknown>;
}

function parse(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return corrupt('Invalid replica UTF-8');
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return corrupt('Invalid replica JSON');
    throw error;
  }
}

function pathValue(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0'))
    corrupt('Invalid replica path');
  if (normalizeAbsolute(value) !== value) corrupt('Noncanonical replica path');
  return value;
}

function finite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) corrupt('Invalid replica timestamp');
  return value;
}

/** Permission bits; `null` = a record stored before modes (ADR-0596): the Linux defaults. */
function modeValue(value: unknown, kind: 'dir' | 'file'): number {
  if (value === null) return kind === 'dir' ? DEFAULT_DIR_MODE : DEFAULT_FILE_MODE;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > PERMISSION_BITS)
    corrupt('Invalid replica mode');
  return value;
}

/** npm writes a bin 0o755: a direct entry of a `node_modules/.bin`, at any depth. */
const NPM_BIN_MODE = 0o755;
const npmBin = (path: string) => dirnameNormalized(path).endsWith('/node_modules/.bin');

function linkTarget(value: unknown): string {
  if (typeof value !== 'string' || value === '' || value.includes('\0'))
    corrupt('Invalid replica link target');
  return value;
}

function unsigned(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    corrupt('Invalid replica range');
  return value;
}

export function segmentName(digest: string): string {
  if (!DIGEST.test(digest)) corrupt('Invalid segment identity');
  return `segment-${digest}.bin`;
}

export async function encodeHead(segments: readonly string[]): Promise<Uint8Array<ArrayBuffer>> {
  for (const digest of segments) segmentName(digest);
  const payload = { version: 1, segments };
  return encoder.encode(
    JSON.stringify({
      ...payload,
      sha256: await replicaDigest(encoder.encode(JSON.stringify(payload))),
    }),
  );
}

export async function decodeHead(bytes: Uint8Array<ArrayBuffer>): Promise<readonly string[]> {
  const value = object(parse(bytes));
  if (value.version !== 1) unsupported('version');
  if (
    Object.keys(value).sort().join(',') !== 'segments,sha256,version' ||
    !Array.isArray(value.segments)
  )
    corrupt('Invalid replica HEAD');
  const segments = value.segments.map((value) => {
    if (typeof value !== 'string') return corrupt('Invalid segment reference');
    segmentName(value);
    return value;
  });
  const actual = await replicaDigest(encoder.encode(JSON.stringify({ version: 1, segments })));
  if (value.sha256 !== actual) corrupt('HEAD checksum mismatch');
  return segments;
}

export interface ReplicaLocation {
  readonly segment: string;
  readonly metadataOffset: number;
  readonly metadata: Uint8Array<ArrayBuffer>;
  readonly offset: number;
  readonly size: number;
  readonly digest: string | null;
}

export interface DecodedReplicaRecord {
  readonly record: ReplicaRecord;
  readonly location: ReplicaLocation;
}

export interface EncodedSegment {
  readonly digest: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly records: readonly DecodedReplicaRecord[];
}

/** Digests asked for at once. */
const DIGESTS = 512;

/**
 * Metadata frames precede one content area; ranges permit targeted native reads. A large tree does
 * not hold the thread: `records` are the caller's no more.
 */
export async function encodeSegment(
  records: readonly ReplicaRecord[],
  paths: readonly string[],
): Promise<EncodedSegment> {
  const turn = takeTurns();
  let contentLength = 0;
  const encodeRecord = async (record: ReplicaRecord) => {
    const path = pathValue(record.path);
    if (record.kind === 'delete') return encoder.encode(JSON.stringify({ kind: 'delete', path }));
    const times = { atime: finite(record.atime), mtime: finite(record.mtime) };
    if (record.kind === 'link')
      return encoder.encode(
        JSON.stringify({ kind: 'link', path, ...times, target: linkTarget(record.target) }),
      );
    const mode = modeValue(record.mode, record.kind);
    if (record.kind === 'dir')
      return encoder.encode(JSON.stringify({ kind: 'dir', path, ...times, mode }));
    const offset = contentLength;
    contentLength += record.bytes.length;
    return encoder.encode(
      JSON.stringify({
        kind: 'file',
        path,
        ...times,
        mode,
        offset,
        size: record.bytes.length,
        digest: await replicaDigest(record.bytes),
      }),
    );
  };
  const metadata: Uint8Array<ArrayBuffer>[] = [];
  for (let start = 0; start < records.length; start += DIGESTS) {
    metadata.push(
      ...(await HostPromise.all(records.slice(start, start + DIGESTS).map(encodeRecord))),
    );
    await turn();
  }
  const header = encoder.encode(
    JSON.stringify({ version: 1, paths: [...new Set(paths.map(pathValue))] }),
  );
  const dataStart =
    MAGIC.length + 8 + header.length + metadata.reduce((size, bytes) => size + 4 + bytes.length, 0);
  const bytes = new Uint8Array(dataStart + contentLength);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC);
  view.setUint32(8, header.length, true);
  bytes.set(header, 12);
  let cursor = 12 + header.length;
  view.setUint32(cursor, records.length, true);
  cursor += 4;
  const locations: { offset: number; bytes: Uint8Array<ArrayBuffer> }[] = [];
  for (const entry of metadata) {
    view.setUint32(cursor, entry.length, true);
    cursor += 4;
    locations.push({ offset: cursor, bytes: entry });
    bytes.set(entry, cursor);
    cursor += entry.length;
  }
  let body = dataStart;
  for (const record of records) {
    if (record.kind !== 'file') continue;
    bytes.set(record.bytes, body);
    body += record.bytes.length;
    await turn();
  }
  const digest = await replicaDigest(bytes);
  let offset = dataStart;
  const decoded: DecodedReplicaRecord[] = [];
  for (const [index, record] of records.entries()) {
    const meta = locations[index];
    if (!meta) throw new Error('Replica encoder lost metadata');
    const value = object(parse(meta.bytes));
    const size = record.kind === 'file' ? record.bytes.length : 0;
    const location: ReplicaLocation = {
      segment: digest,
      metadataOffset: meta.offset,
      metadata: meta.bytes,
      offset,
      size,
      digest: record.kind === 'file' ? String(value.digest) : null,
    };
    offset += size;
    decoded.push({ record, location });
    await turn();
  }
  return { digest, bytes, records: decoded };
}

export async function decodeSegment(
  bytes: Uint8Array<ArrayBuffer>,
  digest: string,
): Promise<readonly DecodedReplicaRecord[]> {
  if ((await replicaDigest(bytes)) !== digest) corrupt('Segment checksum mismatch');
  if (bytes.length < 16 || !MAGIC.every((byte, index) => bytes[index] === byte))
    corrupt('Invalid segment magic');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = 8;
  const readSize = () => {
    if (cursor + 4 > bytes.length) return corrupt('Truncated segment frame');
    const size = view.getUint32(cursor, true);
    cursor += 4;
    return size;
  };
  const readMetadata = () => {
    const length = readSize();
    if (length === 0 || length > bytes.length - cursor) return corrupt('Invalid metadata range');
    const offset = cursor;
    const raw = new Uint8Array(bytes.subarray(cursor, cursor + length));
    cursor += length;
    return { value: object(parse(raw)), offset, raw };
  };
  const header = readMetadata().value;
  if (header.version !== 1) unsupported('version');
  if (!Array.isArray(header.paths)) corrupt('Missing affected paths');
  header.paths.forEach(pathValue);
  const count = readSize();
  if (count > (bytes.length - cursor) / 4) corrupt('Invalid frame count');
  const metadata = Array.from({ length: count }, readMetadata);
  const dataStart = cursor;
  return HostPromise.all(
    metadata.map(async ({ value, offset: metadataOffset, raw }) => {
      const path = pathValue(value.path);
      let record: ReplicaRecord;
      let offset = 0;
      let size = 0;
      let fileDigest: string | null = null;
      if (value.kind === 'delete') {
        record = { kind: 'delete', path };
      } else if (value.kind === 'link') {
        const times = { atime: finite(value.atime), mtime: finite(value.mtime) };
        record = { kind: 'link', path, ...times, target: linkTarget(value.target) };
      } else if (value.kind === 'dir' || value.kind === 'file') {
        // Stored before modes: a `.bin` entry as npm writes it (E60), the rest the defaults.
        const bin = value.mode === null && value.kind === 'file' && npmBin(path);
        const mode = bin ? NPM_BIN_MODE : modeValue(value.mode, value.kind);
        const times = { atime: finite(value.atime), mtime: finite(value.mtime), mode };
        if (value.kind === 'dir') record = { kind: 'dir', path, ...times };
        else {
          offset = unsigned(value.offset);
          size = unsigned(value.size);
          if (size > bytes.length - dataStart || offset > bytes.length - dataStart - size)
            corrupt('Content range outside segment');
          if (typeof value.digest !== 'string' || !DIGEST.test(value.digest))
            corrupt('Invalid content identity');
          fileDigest = value.digest;
          const content = new Uint8Array(
            bytes.subarray(dataStart + offset, dataStart + offset + size),
          );
          if ((await replicaDigest(content)) !== fileDigest) corrupt('Content checksum mismatch');
          record = { kind: 'file', path, ...times, bytes: content };
        }
      } else unsupported('record-kind');
      return {
        record,
        location: {
          segment: digest,
          metadataOffset,
          metadata: raw,
          offset: dataStart + offset,
          size,
          digest: fileDigest,
        },
      };
    }),
  );
}

export type CommittedReplicaEntry = Pick<ReplicaImage, 'path' | 'atime' | 'mtime'> & {
  readonly location: ReplicaLocation | null;
} & (
    | { readonly kind: 'file' | 'dir'; readonly mode: number }
    | { readonly kind: 'link'; readonly target: string }
  );

/**
 * The committed entries, and beside them the paths in each directory: a removed directory costs its
 * contents. Both change only in {@link put} and {@link remove}.
 */
export class ReplicaEntries {
  readonly #byPath: Map<string, CommittedReplicaEntry>;
  /** By directory; `null`: read from `#byPath` when a directory is next removed. */
  #children: Map<string, Set<string>> | null;

  constructor(
    byPath: Map<string, CommittedReplicaEntry>,
    children: Map<string, Set<string>> | null = null,
  ) {
    this.#byPath = byPath;
    this.#children = children;
  }

  /** A copy to apply a commit to. It takes `#children` over, as only one of the two can be right about
   * them: if the commit does not land, the copy is dropped, and the next removal of a directory here
   * reads them from `#byPath` again. */
  next(): ReplicaEntries {
    const next = new ReplicaEntries(new Map(this.#byPath), this.#children);
    this.#children = null;
    return next;
  }

  get(path: string): CommittedReplicaEntry | undefined {
    return this.#byPath.get(path);
  }

  keys(): IterableIterator<string> {
    return this.#byPath.keys();
  }

  values(): IterableIterator<CommittedReplicaEntry> {
    return this.#byPath.values();
  }

  /** The parent is a directory here: nothing is below a file, a link or an absent path. */
  put(entry: CommittedReplicaEntry): void {
    if (this.#children && !this.#byPath.has(entry.path)) addChild(this.#children, entry.path);
    this.#byPath.set(entry.path, entry);
  }

  /** `path` and all below it, removed; the root itself stays. */
  remove(path: string): readonly string[] {
    const kind = this.#byPath.get(path)?.kind;
    if (kind === undefined) return [];
    const removed = [path];
    if (kind === 'dir') {
      this.#children ??= childrenByDirectory(this.#byPath.keys());
      for (const directory of removed) {
        for (const child of this.#children.get(directory) ?? []) removed.push(child);
        this.#children.delete(directory);
      }
    }
    if (path === '/') removed.shift();
    else this.#children?.get(dirnameNormalized(path))?.delete(path);
    for (const gone of removed) this.#byPath.delete(gone);
    return removed;
  }
}

function addChild(children: Map<string, Set<string>>, path: string): void {
  if (path === '/') return;
  const parent = dirnameNormalized(path);
  const siblings = children.get(parent);
  if (siblings) siblings.add(path);
  else children.set(parent, new Set([path]));
}

function childrenByDirectory(paths: Iterable<string>): Map<string, Set<string>> {
  const children = new Map<string, Set<string>>();
  for (const path of paths) addChild(children, path);
  return children;
}

/** Apply ordered images/tombstones; never retain a second live content cache. */
export function applyReplicaRecords(
  entries: ReplicaEntries,
  records: readonly { record: ReplicaRecord; location: ReplicaLocation | null }[],
  content?: Map<string, ReplicaImage>,
): void {
  for (const { record, location } of records) {
    if (record.kind === 'delete') {
      for (const path of entries.remove(record.path)) content?.delete(path);
      continue;
    }
    const parent = record.path === '/' ? null : entries.get(dirnameNormalized(record.path));
    if (record.path !== '/' && parent?.kind !== 'dir') corrupt(`Missing parent for ${record.path}`);
    const previous = entries.get(record.path);
    if (previous && previous.kind !== record.kind)
      corrupt(`Kind replacement without deletion at ${record.path}`);
    if (record.path === '/' && record.kind !== 'dir') corrupt('Replica root is not a directory');
    entries.put({
      path: record.path,
      atime: record.atime,
      mtime: record.mtime,
      ...(record.kind === 'link'
        ? { kind: record.kind, target: record.target }
        : { kind: record.kind, mode: record.mode }),
      location,
    });
    content?.set(record.path, record);
  }
}

export function emptyReplicaEntries(): ReplicaEntries {
  return new ReplicaEntries(
    new Map([['/', { kind: 'dir', path: '/', atime: 0, mtime: 0, mode: 0o755, location: null }]]),
    new Map(),
  );
}
