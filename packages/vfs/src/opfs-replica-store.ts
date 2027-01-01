/// <reference lib="webworker" />
import { VfsError, linkAt } from './errors.ts';
import { blobBytes } from './host-bytes.ts';
import {
  PERSIST_OPERATION_REPORT_TIMEOUT_MS,
  type PersistOperation,
} from './opfs-drain-scheduler.ts';
import { OpfsPreloadError } from './opfs-preload.ts';
import {
  type CommittedReplicaEntry,
  ReplicaCorruptionError,
  applyReplicaRecords,
  decodeHead,
  decodeSegment,
  emptyReplicaEntries,
  encodeHead,
  encodeSegment,
  replicaDigest,
  segmentName,
} from './opfs-replica-codec.ts';
import type {
  OpfsLayoutIssue,
  ReplicaAdmissionEvent,
  ReplicaImage,
  ReplicaPersistence,
  ReplicaRecord,
} from './opfs-replica-types.ts';
import { dirnameNormalized, normalizeAbsolute } from './path.ts';
import type { VfsDirent, VfsStat } from './types.ts';

const DIRECTORY = '.rifty-replica-v1';
const HEAD = 'HEAD';
const GUARD = 'writer.lock';
const MIN_COMPACTION_BYTES = 4 * 1024 * 1024;
const REPAIR_SEGMENTS = 64;
const MAX_SEGMENTS = 256;
const REFUSED_ROOM_MS = 1000;
/** At load: a program may put its own in its place, whose callbacks end with it (ADR-0697). */
const HostPromise = Promise;
/** In the no-COI owner a program can replace both later. */
const hostSetTimeout = globalThis.setTimeout;
const hostNow = performance.now.bind(performance);

/** ADR-0428: terminate() may leave a busy native writer alive briefly. Never steal its guard. */
async function acquireGuard(
  directory: FileSystemDirectoryHandle,
  timeoutMs: number,
  onAdmission?: (event: ReplicaAdmissionEvent) => void,
): Promise<FileSystemSyncAccessHandle> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new RangeError('OPFS replica admission timeout must be positive and finite');
  // The global's: storage opens before a program runs.
  const deadline = performance.now() + timeoutMs;
  let expired = false;
  let lastContention: unknown;
  const timeoutError = () =>
    Object.assign(
      new Error(`OPFS replica writer admission timed out after ${timeoutMs}ms`, {
        cause: lastContention,
      }),
      lastContention === undefined ? {} : { code: 'ERR_STORAGE_OCCUPIED' },
    );
  let timer!: ReturnType<typeof globalThis.setTimeout>;
  const timeout = new HostPromise<never>((_, reject) => {
    timer = globalThis.setTimeout(() => {
      expired = true;
      reject(timeoutError());
    }, timeoutMs);
  });
  const acquiring = (async () => {
    const file = await directory.getFileHandle(GUARD, { create: true });
    for (;;) {
      if (expired || performance.now() >= deadline) throw timeoutError();
      let handle: FileSystemSyncAccessHandle;
      try {
        handle = await file.createSyncAccessHandle();
      } catch (cause) {
        if ((cause as { name?: string } | null)?.name !== 'NoModificationAllowedError') throw cause;
        if (lastContention === undefined) {
          const native = cause as DOMException;
          onAdmission?.({
            phase: 'waiting-for-storage-writer',
            cause: { name: native.name, message: native.message },
          });
        }
        lastContention = cause;
        await new HostPromise<void>((resolve) => globalThis.setTimeout(resolve, 25));
        continue;
      }
      if (expired || performance.now() >= deadline) {
        handle.close();
        throw timeoutError();
      }
      onAdmission?.({ phase: 'storage-admitted' });
      return handle;
    }
  })();
  try {
    return await HostPromise.race([acquiring, timeout]);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function absent(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'NotFoundError';
}

async function writeNative(
  root: FileSystemDirectoryHandle,
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const file = await root.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort();
    } catch {
      /* Native close may already have settled. */
    }
    throw error;
  }
}

interface LoadedReplica {
  readonly segments: readonly string[];
  readonly sizes: readonly number[];
  readonly entries: Map<string, CommittedReplicaEntry>;
  readonly images: readonly ReplicaImage[];
}

async function load(root: FileSystemDirectoryHandle): Promise<LoadedReplica> {
  let head: FileSystemFileHandle;
  try {
    head = await root.getFileHandle(HEAD);
  } catch (error) {
    if (!absent(error)) throw error;
    return { segments: [], sizes: [], entries: emptyReplicaEntries(), images: [] };
  }
  const bytes = await blobBytes(await head.getFile());
  // Creating the first HEAD precedes atomic close; death can leave it empty.
  const segments = bytes.length === 0 ? [] : await decodeHead(bytes);
  const entries = emptyReplicaEntries();
  const images = new Map<string, ReplicaImage>();
  const sizes: number[] = [];
  for (const digest of segments) {
    let file: File;
    try {
      file = await (await root.getFileHandle(segmentName(digest))).getFile();
    } catch (error) {
      if (absent(error)) throw new ReplicaCorruptionError('Committed segment is missing');
      throw error;
    }
    sizes.push(file.size);
    const records = await decodeSegment(await blobBytes(file), digest);
    applyReplicaRecords(entries, records, images);
  }
  return { segments, sizes, entries, images: [...images.values()] };
}

export class OpfsReplicaStore implements ReplicaPersistence {
  #entries: Map<string, CommittedReplicaEntry>;
  #segments: readonly string[];
  #sizes: readonly number[];
  #closing = false;
  #guard: FileSystemSyncAccessHandle | null;
  #forceBase = false;
  /** A tree was refused: garbage that asks for the next one. */
  #postponed = 0;
  readonly #readers = new Set<Promise<void>>();
  readonly layoutIssue?: OpfsLayoutIssue;

  private constructor(
    private readonly root: FileSystemDirectoryHandle,
    guard: FileSystemSyncAccessHandle,
    loaded: LoadedReplica,
    issue?: OpfsLayoutIssue,
  ) {
    this.#guard = guard;
    this.#entries = loaded.entries;
    this.#segments = loaded.segments;
    this.#sizes = loaded.sizes;
    if (issue) this.layoutIssue = issue;
  }

  static async open(
    root: FileSystemDirectoryHandle,
    timeoutMs = PERSIST_OPERATION_REPORT_TIMEOUT_MS,
    onAdmission?: (event: ReplicaAdmissionEvent) => void,
  ): Promise<{
    readonly store: OpfsReplicaStore;
    readonly images: readonly ReplicaImage[];
  }> {
    const directory = await root.getDirectoryHandle(DIRECTORY, { create: true });
    let guard: FileSystemSyncAccessHandle;
    try {
      guard = await acquireGuard(directory, timeoutMs, onAdmission);
    } catch (cause) {
      // A competing owner must not become an apparently successful memory owner.
      const occupied = (cause as { code?: unknown } | null)?.code === 'ERR_STORAGE_OCCUPIED';
      const error = new OpfsPreloadError(
        new Error('OPFS replica writer is unavailable or already occupied', { cause }),
      );
      if (occupied)
        Object.assign(error, { code: 'ERR_STORAGE_OCCUPIED', cause: (cause as Error).cause });
      throw error;
    }
    try {
      let loaded: LoadedReplica;
      let issue: OpfsLayoutIssue | undefined;
      try {
        loaded = await load(directory);
      } catch (cause) {
        if (!(cause instanceof ReplicaCorruptionError))
          throw cause instanceof OpfsPreloadError ? cause : new OpfsPreloadError(cause);
        // Keep physical evidence; the next genuine mutation publishes the fresh tree.
        loaded = { segments: [], sizes: [], entries: emptyReplicaEntries(), images: [] };
        issue = {
          kind: 'corrupt',
          summary: `Stored replica could not be restored: ${cause.message}. Projects must be materialized again; old bytes remain.`,
        };
      }
      if (!issue && loaded.segments.length === 0) {
        for await (const [name] of root as unknown as AsyncIterable<[string, FileSystemHandle]>) {
          // The other: rifty's own too, the files a no-COI child gets its answers by (ADR-0737).
          if (name === DIRECTORY || name === '.rifty-child-replies') continue;
          issue = {
            kind: 'legacy',
            summary:
              'Legacy per-file storage was not carried over. Old bytes remain; projects must be materialized from their definitions.',
          };
          break;
        }
      }
      return {
        store: new OpfsReplicaStore(directory, guard, loaded, issue),
        images: loaded.images,
      };
    } catch (error) {
      guard.close();
      throw error;
    }
  }

  assertWritable(): void {
    if (this.#closing || this.#guard === null)
      throw new VfsError('EPERM', '/', 'OPFS replica is closed');
  }

  closeAfter(settled: Promise<void>): void {
    if (this.#closing) return;
    this.#closing = true;
    void HostPromise.all([settled, ...this.#readers]).then(() => {
      this.#guard?.close();
      this.#guard = null;
    });
  }

  release(): boolean {
    if (this.#readers.size > 0) return false;
    this.#closing = true;
    this.#guard?.close();
    this.#guard = null;
    return true;
  }

  async commit(
    mutations: readonly PersistOperation[],
    records: readonly ReplicaRecord[],
    unsaved: boolean,
    capture: (held: ReadonlyMap<string, ReplicaImage>) => readonly ReplicaImage[],
  ): Promise<{ readonly base: boolean }> {
    if (this.#guard === null) throw new VfsError('EPERM', '/', 'OPFS replica writer was closed');
    const nextBytes = records.reduce(
      (size, entry) => size + (entry.kind === 'file' ? entry.bytes.length : 0),
      0,
    );
    const appended = this.#sizes.slice(1).reduce((sum, size) => sum + size, 0);
    const grown = appended + nextBytes >= Math.max(MIN_COMPACTION_BYTES, this.#sizes[0] ?? 0);
    const previous = this.#segments;
    const many = previous.length >= REPAIR_SEGMENTS;
    let live = 0;
    for (const { location } of this.#entries.values())
      if (location) live += 4 + location.metadata.length + location.size;
    const garbage = this.#sizes.reduce((sum, size) => sum + size, 0) - live;
    // Nothing may be appended to nothing, or to a damaged segment.
    const only = this.#forceBase || previous.length === 0;
    const due =
      only ||
      previous.length % MAX_SEGMENTS === 0 ||
      garbage >= Math.max(this.#postponed, many ? live : Math.max(MIN_COMPACTION_BYTES, live)) ||
      // Only the whole tree repairs paths an earlier commit lost, and takes a batch that does not
      // fit without them.
      (unsaved && (many || grown || !this.fits(records)));
    const paths = [...new Set(mutations.flatMap((operation) => operation.paths))];
    // The only capture, before the first await: later the program is in the middle of the next batch.
    const held = () =>
      records.flatMap((record) =>
        record.kind === 'delete' ? [] : ([[record.path, record]] as const),
      );
    const images = due ? capture(new Map(held())) : null;
    // HEAD is not touched before one of these is on the disk.
    const write = async (base: boolean, content: readonly ReplicaRecord[]) => {
      const encoded = await encodeSegment(content, paths);
      const entries = base ? emptyReplicaEntries() : new Map(this.#entries);
      applyReplicaRecords(entries, encoded.records);
      await writeNative(this.root, segmentName(encoded.digest), encoded.bytes);
      return { base, encoded, entries };
    };
    // The disk gives back what a refused tree took a moment later: until then ask again.
    let until = 0;
    const patiently = async <T>(step: () => Promise<T>): Promise<T> => {
      for (;;) {
        // Nothing goes beside a segment a reader has found damaged since the tree was refused.
        if (until > 0 && this.#forceBase)
          throw new ReplicaCorruptionError('A listed segment is damaged');
        try {
          return await step();
        } catch (error) {
          if (error instanceof ReplicaCorruptionError || hostNow() >= until) throw error;
          await new HostPromise<void>((resolve) => hostSetTimeout(resolve, 20));
        }
      }
    };
    const append = () => write(false, records);
    const tree = (content: readonly ReplicaImage[]) =>
      write(true, content).catch((refusal) => {
        if (only) throw refusal;
        this.#postponed = garbage + MIN_COMPACTION_BYTES;
        until = hostNow() + REFUSED_ROOM_MS;
        // The batch alone may fit.
        return patiently(append).catch(() => {
          throw refusal;
        });
      });
    const { base, encoded, entries } = await (images ? tree(images) : append());
    const segments = base ? [encoded.digest] : [...previous, encoded.digest];
    const head = await encodeHead(segments);
    await patiently(() => writeNative(this.root, HEAD, head));
    const retiringReaders = base ? [...this.#readers] : [];
    this.#entries = entries;
    this.#segments = segments;
    this.#sizes = base ? [encoded.bytes.length] : [...this.#sizes, encoded.bytes.length];
    // A reader found a segment this HEAD lists damaged meanwhile: on the disk, not saved, until a tree.
    if (!base && this.#forceBase) throw new ReplicaCorruptionError('A listed segment is damaged');
    if (base) {
      this.#forceBase = false;
      this.#postponed = 0;
      // New readers use the new map; only already-admitted native reads retain old segments.
      await HostPromise.all(retiringReaders);
      // HEAD already certifies the tree. Failed reclamation leaves only unreachable bytes.
      for (const digest of previous) {
        if (digest === encoded.digest) continue;
        try {
          await this.root.removeEntry(segmentName(digest));
        } catch {
          /* Reclaim is best-effort. */
        }
      }
    }
    return { base };
  }

  /** Not when a failed removal left another kind of entry at a path; the commit applies the same way. */
  private fits(records: readonly ReplicaRecord[]): boolean {
    try {
      applyReplicaRecords(
        new Map(this.#entries),
        records.map((record) => ({ record, location: null })),
      );
      return true;
    } catch {
      return false;
    }
  }

  private async reading<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const settled = new HostPromise<void>((resolve) => {
      release = resolve;
    });
    this.#readers.add(settled);
    try {
      return await operation();
    } finally {
      this.#readers.delete(settled);
      release();
    }
  }

  /** A link on the way is ELINK. Only readlink takes a final link as is. */
  private entry(path: string, follow = true): CommittedReplicaEntry {
    this.assertWritable();
    const entry = this.#entries.get(path);
    if (follow && entry?.kind === 'link') throw linkAt(path);
    if (entry) return entry;
    let parent = path;
    while (parent !== '/') {
      parent = dirnameNormalized(parent);
      const kind = this.#entries.get(parent)?.kind;
      if (kind === 'link') throw linkAt(parent);
      if (kind === 'file') throw new VfsError('ENOTDIR', path);
    }
    throw new VfsError('ENOENT', path);
  }

  /** A read failed on it: the next commit writes the tree, unless a landed one has replaced it. */
  private damaged(segment: string): void {
    if (this.#segments.includes(segment)) this.#forceBase = true;
  }

  private async nativeEntry(entry: CommittedReplicaEntry): Promise<File | null> {
    const location = entry.location;
    if (!location) return null; // Empty mounted root has no persisted record yet.
    try {
      const file = await (await this.root.getFileHandle(segmentName(location.segment))).getFile();
      const metadata = await blobBytes(
        file.slice(location.metadataOffset, location.metadataOffset + location.metadata.length),
      );
      if (
        metadata.length !== location.metadata.length ||
        !metadata.every((byte, index) => byte === location.metadata[index])
      )
        throw new ReplicaCorruptionError('Native replica metadata changed');
      return file;
    } catch (error) {
      this.damaged(location.segment);
      throw error;
    }
  }

  async readFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
    return this.reading(async () => {
      const normalized = normalizeAbsolute(path);
      const entry = this.entry(normalized);
      if (entry.kind !== 'file') throw new VfsError('EISDIR', path);
      const file = await this.nativeEntry(entry);
      const location = entry.location;
      if (!file || !location || location.digest === null)
        throw new VfsError('EIO', path, 'Missing native file record');
      const content = file.slice(location.offset, location.offset + location.size);
      const bytes = await blobBytes(content).catch((error) => {
        this.damaged(location.segment);
        throw error;
      });
      if (bytes.length !== location.size || (await replicaDigest(bytes)) !== location.digest) {
        this.damaged(location.segment);
        throw new VfsError('EIO', path, 'Native replica content checksum mismatch');
      }
      return bytes;
    });
  }

  async readlink(path: string): Promise<string> {
    return this.reading(async () => {
      const entry = this.entry(normalizeAbsolute(path), false);
      if (entry.kind !== 'link') throw new VfsError('EINVAL', path);
      await this.nativeEntry(entry);
      return entry.target;
    });
  }

  async stat(path: string): Promise<VfsStat> {
    return this.reading(async () => {
      const entry = this.entry(normalizeAbsolute(path));
      await this.nativeEntry(entry);
      if (entry.kind === 'file' && entry.location === null)
        throw new VfsError('EIO', path, 'Missing native file record');
      return {
        isFile: entry.kind === 'file',
        isDirectory: entry.kind === 'dir',
        size: entry.location?.size ?? 0,
        mtime: entry.mtime,
        ...(entry.kind === 'link' ? {} : { mode: entry.mode }),
      };
    });
  }

  async readdir(path: string): Promise<readonly VfsDirent[]> {
    return this.reading(async () => {
      const entries = this.#entries;
      const normalized = normalizeAbsolute(path);
      const entry = this.entry(normalized);
      if (entry.kind !== 'dir') throw new VfsError('ENOTDIR', path);
      await this.nativeEntry(entry);
      const children: VfsDirent[] = [];
      for (const child of entries.values()) {
        if (child.path !== normalized && dirnameNormalized(child.path) === normalized)
          children.push({
            name: child.path.slice(child.path.lastIndexOf('/') + 1),
            isFile: child.kind === 'file',
            isDirectory: child.kind === 'dir',
            isSymbolicLink: child.kind === 'link',
          });
      }
      return children.sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
    });
  }
}
