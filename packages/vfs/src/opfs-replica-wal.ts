/// <reference lib="webworker" />
/**
 * Prototype Replica v2: append-only FileSystemSyncAccessHandle WAL with CRC32 framing,
 * binary metadata, content-addressed shared-buffer blob dedup, and O(1) rename records.
 *
 * FORMAT CHANGE (prototype): uses `.rifty-replica-v2/wal.bin` instead of `.rifty-replica-v1`.
 */
import { VfsError, linkAt } from './errors.ts';
import {
  PERSIST_OPERATION_REPORT_TIMEOUT_MS,
  type PersistOperation,
} from './opfs-drain-scheduler.ts';
import { OpfsPreloadError } from './opfs-preload.ts';
import type {
  OpfsLayoutIssue,
  ReplicaAdmissionEvent,
  ReplicaImage,
  ReplicaPersistence,
  ReplicaRecord,
} from './opfs-replica-types.ts';
import {
  FRAME_MAGIC,
  type LoadedWal,
  REC_DELETE,
  REC_DIR,
  REC_FILE_INLINE,
  REC_FILE_REF,
  REC_LINK,
  REC_RENAME,
  TRAILER_MAGIC,
  type WalBlobLoc,
  type WalEntry,
  bytesEqual,
  contentFingerprint,
  crc32,
  deleteSubtree,
  renameSubtree,
  replayWal,
  walEncoder,
} from './opfs-replica-wal-codec.ts';
import { dirnameNormalized, normalizeAbsolute } from './path.ts';
import type { VfsDirent, VfsStat } from './types.ts';

const DIRECTORY = '.rifty-replica-v2';
const WAL_FILE = 'wal.bin';
const GUARD = 'writer.lock';

async function acquireGuard(
  directory: FileSystemDirectoryHandle,
  timeoutMs: number,
  onAdmission?: (event: ReplicaAdmissionEvent) => void,
): Promise<FileSystemSyncAccessHandle> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new RangeError('OPFS replica admission timeout must be positive and finite');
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
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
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
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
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
    return await Promise.race([acquiring, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class OpfsReplicaWalStore implements ReplicaPersistence {
  #entries: Map<string, WalEntry>;
  #blobs: Map<number, WalBlobLoc>;
  #blobOfBuffer: WeakMap<Uint8Array, number>;
  #fpToBlob: Map<string, { id: number; bytes: Uint8Array<ArrayBuffer> }>;
  #nextBlobId: number;
  #walOffset: number;
  #closing = false;
  #guard: FileSystemSyncAccessHandle | null;
  #wal: FileSystemSyncAccessHandle | null;
  readonly layoutIssue?: OpfsLayoutIssue;

  private constructor(
    guard: FileSystemSyncAccessHandle,
    wal: FileSystemSyncAccessHandle,
    loaded: LoadedWal,
  ) {
    this.#guard = guard;
    this.#wal = wal;
    this.#entries = loaded.entries;
    this.#blobs = loaded.blobs;
    this.#blobOfBuffer = loaded.blobOfBuffer;
    this.#fpToBlob = loaded.fpToBlob;
    this.#nextBlobId = loaded.nextBlobId;
    this.#walOffset = loaded.validOffset;
  }

  static async open(
    root: FileSystemDirectoryHandle,
    timeoutMs = PERSIST_OPERATION_REPORT_TIMEOUT_MS,
    onAdmission?: (event: ReplicaAdmissionEvent) => void,
  ): Promise<{ readonly store: OpfsReplicaWalStore; readonly images: readonly ReplicaImage[] }> {
    const directory = await root.getDirectoryHandle(DIRECTORY, { create: true });
    let guard: FileSystemSyncAccessHandle;
    try {
      guard = await acquireGuard(directory, timeoutMs, onAdmission);
    } catch (cause) {
      const occupied = (cause as { code?: unknown } | null)?.code === 'ERR_STORAGE_OCCUPIED';
      const error = new OpfsPreloadError(
        new Error('OPFS replica writer is unavailable or already occupied', { cause }),
      );
      if (occupied)
        Object.assign(error, { code: 'ERR_STORAGE_OCCUPIED', cause: (cause as Error).cause });
      throw error;
    }
    let wal: FileSystemSyncAccessHandle | null = null;
    try {
      const walFile = await directory.getFileHandle(WAL_FILE, { create: true });
      wal = await walFile.createSyncAccessHandle();
      const loaded = replayWal(wal);
      return { store: new OpfsReplicaWalStore(guard, wal, loaded), images: loaded.images };
    } catch (error) {
      wal?.close();
      guard.close();
      throw error instanceof OpfsPreloadError ? error : new OpfsPreloadError(error);
    }
  }

  assertWritable(): void {
    if (this.#closing || this.#guard === null || this.#wal === null) {
      throw new VfsError('EPERM', '/', 'OPFS replica is closed');
    }
  }

  closeAfter(settled: Promise<void>): void {
    if (this.#closing) return;
    this.#closing = true;
    void settled.finally(() => {
      try {
        this.#wal?.flush();
      } catch {}
      try {
        this.#wal?.close();
      } catch {}
      this.#wal = null;
      try {
        this.#guard?.close();
      } catch {}
      this.#guard = null;
    });
  }

  async commitRenames(
    renames: readonly { readonly from: string; readonly to: string }[],
  ): Promise<{ readonly base: boolean }> {
    const wal = this.#wal;
    if (this.#guard === null || wal === null) {
      throw new VfsError('EPERM', '/', 'OPFS replica writer was closed');
    }
    if (renames.length === 0) return { base: false };
    const encoded = renames.map((r) => ({
      from: r.from,
      to: r.to,
      fromBytes: walEncoder.encode(r.from),
      toBytes: walEncoder.encode(r.to),
    }));
    let payloadLen = 4;
    for (const r of encoded)
      payloadLen += 1 + 2 + r.fromBytes.byteLength + 2 + r.toBytes.byteLength;
    const totalLen = 12 + payloadLen + 8;
    const frame = new Uint8Array(totalLen);
    const view = new DataView(frame.buffer);
    view.setUint32(0, FRAME_MAGIC, true);
    view.setUint32(4, payloadLen, true);
    let c = 12;
    view.setUint32(c, encoded.length, true);
    c += 4;
    for (const r of encoded) {
      frame[c++] = REC_RENAME;
      view.setUint16(c, r.fromBytes.byteLength, true);
      c += 2;
      frame.set(r.fromBytes, c);
      c += r.fromBytes.byteLength;
      view.setUint16(c, r.toBytes.byteLength, true);
      c += 2;
      frame.set(r.toBytes, c);
      c += r.toBytes.byteLength;
    }
    view.setUint32(8, crc32(frame, 12, c), true);
    view.setUint32(c, TRAILER_MAGIC, true);
    view.setUint32(c + 4, payloadLen, true);
    wal.write(frame, { at: this.#walOffset });
    wal.flush();
    this.#walOffset += totalLen;
    for (const r of encoded) renameSubtree(this.#entries, r.from, r.to);
    return { base: false };
  }

  async commit(
    _mutations: readonly PersistOperation[],
    records: readonly ReplicaRecord[],
    _capture: () => readonly ReplicaImage[],
  ): Promise<{ readonly base: boolean }> {
    const wal = this.#wal;
    if (this.#guard === null || wal === null) {
      throw new VfsError('EPERM', '/', 'OPFS replica writer was closed');
    }
    if (records.length === 0) return { base: false };

    type EncodedRec =
      | { tag: typeof REC_DELETE; pathBytes: Uint8Array; path: string }
      | {
          tag: typeof REC_DIR;
          pathBytes: Uint8Array;
          path: string;
          atime: number;
          mtime: number;
          mode: number;
        }
      | {
          tag: typeof REC_LINK;
          pathBytes: Uint8Array;
          path: string;
          atime: number;
          mtime: number;
          targetBytes: Uint8Array;
          target: string;
        }
      | {
          tag: typeof REC_FILE_INLINE;
          blobId: number;
          pathBytes: Uint8Array;
          path: string;
          atime: number;
          mtime: number;
          mode: number;
          bytes: Uint8Array<ArrayBuffer>;
          fp: string;
        }
      | {
          tag: typeof REC_FILE_REF;
          blobId: number;
          pathBytes: Uint8Array;
          path: string;
          atime: number;
          mtime: number;
          mode: number;
        };

    const planned: EncodedRec[] = [];
    let payloadLen = 4;
    const batchNewFp = new Map<string, { id: number; bytes: Uint8Array<ArrayBuffer> }>();

    for (const rec of records) {
      const pathBytes = walEncoder.encode(rec.path);
      if (rec.kind === 'delete') {
        planned.push({ tag: REC_DELETE, pathBytes, path: rec.path });
        payloadLen += 1 + 2 + pathBytes.byteLength;
      } else if (rec.kind === 'dir') {
        planned.push({
          tag: REC_DIR,
          pathBytes,
          path: rec.path,
          atime: rec.atime,
          mtime: rec.mtime,
          mode: rec.mode,
        });
        payloadLen += 1 + 2 + pathBytes.byteLength + 18;
      } else if (rec.kind === 'link') {
        const targetBytes = walEncoder.encode(rec.target);
        planned.push({
          tag: REC_LINK,
          pathBytes,
          path: rec.path,
          atime: rec.atime,
          mtime: rec.mtime,
          targetBytes,
          target: rec.target,
        });
        payloadLen += 1 + 2 + pathBytes.byteLength + 16 + 2 + targetBytes.byteLength;
      } else {
        let existingId = this.#blobOfBuffer.get(rec.bytes);
        let fp = '';
        if (existingId === undefined) {
          fp = contentFingerprint(rec.bytes);
          const hit = this.#fpToBlob.get(fp) ?? batchNewFp.get(fp);
          if (hit && bytesEqual(hit.bytes, rec.bytes)) {
            existingId = hit.id;
            this.#blobOfBuffer.set(rec.bytes, existingId);
          }
        }
        if (existingId !== undefined) {
          planned.push({
            tag: REC_FILE_REF,
            blobId: existingId,
            pathBytes,
            path: rec.path,
            atime: rec.atime,
            mtime: rec.mtime,
            mode: rec.mode,
          });
          payloadLen += 1 + 4 + 2 + pathBytes.byteLength + 18;
        } else {
          const blobId = this.#nextBlobId++;
          batchNewFp.set(fp, { id: blobId, bytes: rec.bytes });
          this.#blobOfBuffer.set(rec.bytes, blobId);
          planned.push({
            tag: REC_FILE_INLINE,
            blobId,
            pathBytes,
            path: rec.path,
            atime: rec.atime,
            mtime: rec.mtime,
            mode: rec.mode,
            bytes: rec.bytes,
            fp,
          });
          payloadLen += 1 + 4 + 2 + pathBytes.byteLength + 18 + 4 + rec.bytes.byteLength;
        }
      }
    }

    const totalLen = 12 + payloadLen + 8;
    const frame = new Uint8Array(totalLen);
    const view = new DataView(frame.buffer);
    view.setUint32(0, FRAME_MAGIC, true);
    view.setUint32(4, payloadLen, true);
    let c = 12;
    view.setUint32(c, planned.length, true);
    c += 4;

    const newBlobOffsets: Array<{
      id: number;
      offset: number;
      size: number;
      fp: string;
      bytes: Uint8Array<ArrayBuffer>;
    }> = [];

    for (const item of planned) {
      frame[c++] = item.tag;
      if (item.tag === REC_DELETE) {
        view.setUint16(c, item.pathBytes.byteLength, true);
        c += 2;
        frame.set(item.pathBytes, c);
        c += item.pathBytes.byteLength;
      } else if (item.tag === REC_DIR) {
        view.setUint16(c, item.pathBytes.byteLength, true);
        c += 2;
        frame.set(item.pathBytes, c);
        c += item.pathBytes.byteLength;
        view.setFloat64(c, item.atime, true);
        c += 8;
        view.setFloat64(c, item.mtime, true);
        c += 8;
        view.setUint16(c, item.mode, true);
        c += 2;
      } else if (item.tag === REC_LINK) {
        view.setUint16(c, item.pathBytes.byteLength, true);
        c += 2;
        frame.set(item.pathBytes, c);
        c += item.pathBytes.byteLength;
        view.setFloat64(c, item.atime, true);
        c += 8;
        view.setFloat64(c, item.mtime, true);
        c += 8;
        view.setUint16(c, item.targetBytes.byteLength, true);
        c += 2;
        frame.set(item.targetBytes, c);
        c += item.targetBytes.byteLength;
      } else if (item.tag === REC_FILE_REF) {
        view.setUint32(c, item.blobId, true);
        c += 4;
        view.setUint16(c, item.pathBytes.byteLength, true);
        c += 2;
        frame.set(item.pathBytes, c);
        c += item.pathBytes.byteLength;
        view.setFloat64(c, item.atime, true);
        c += 8;
        view.setFloat64(c, item.mtime, true);
        c += 8;
        view.setUint16(c, item.mode, true);
        c += 2;
      } else {
        view.setUint32(c, item.blobId, true);
        c += 4;
        view.setUint16(c, item.pathBytes.byteLength, true);
        c += 2;
        frame.set(item.pathBytes, c);
        c += item.pathBytes.byteLength;
        view.setFloat64(c, item.atime, true);
        c += 8;
        view.setFloat64(c, item.mtime, true);
        c += 8;
        view.setUint16(c, item.mode, true);
        c += 2;
        view.setUint32(c, item.bytes.byteLength, true);
        c += 4;
        newBlobOffsets.push({
          id: item.blobId,
          offset: this.#walOffset + c,
          size: item.bytes.byteLength,
          fp: item.fp,
          bytes: item.bytes,
        });
        frame.set(item.bytes, c);
        c += item.bytes.byteLength;
      }
    }

    view.setUint32(8, crc32(frame, 12, c), true);
    view.setUint32(c, TRAILER_MAGIC, true);
    view.setUint32(c + 4, payloadLen, true);

    wal.write(frame, { at: this.#walOffset });
    wal.flush();
    this.#walOffset += totalLen;

    for (const b of newBlobOffsets) {
      this.#blobs.set(b.id, { id: b.id, offset: b.offset, size: b.size });
      this.#fpToBlob.set(b.fp, { id: b.id, bytes: b.bytes });
    }
    for (const item of planned) {
      if (item.tag === REC_DELETE) {
        deleteSubtree(this.#entries, item.path);
      } else if (item.tag === REC_DIR) {
        this.#entries.set(item.path, {
          kind: 'dir',
          path: item.path,
          atime: item.atime,
          mtime: item.mtime,
          mode: item.mode,
        });
      } else if (item.tag === REC_LINK) {
        this.#entries.set(item.path, {
          kind: 'link',
          path: item.path,
          atime: item.atime,
          mtime: item.mtime,
          target: item.target,
        });
      } else {
        this.#entries.set(item.path, {
          kind: 'file',
          path: item.path,
          atime: item.atime,
          mtime: item.mtime,
          mode: item.mode,
          blobId: item.blobId,
        });
      }
    }
    return { base: false };
  }

  private entry(path: string): WalEntry {
    this.assertWritable();
    const entry = this.#entries.get(path);
    if (entry?.kind === 'link') throw linkAt(path);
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

  async readFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const normalized = normalizeAbsolute(path);
    const entry = this.entry(normalized);
    if (entry.kind !== 'file') throw new VfsError('EISDIR', path);
    const loc = entry.blobId !== undefined ? this.#blobs.get(entry.blobId) : undefined;
    if (!loc || this.#wal === null)
      throw new VfsError('EIO', path, 'Missing native WAL file record');
    const out = new Uint8Array(loc.size);
    if (loc.size > 0) this.#wal.read(out, { at: loc.offset });
    return out;
  }

  async stat(path: string): Promise<VfsStat> {
    const entry = this.entry(normalizeAbsolute(path));
    const size =
      entry.kind === 'file' && entry.blobId !== undefined
        ? (this.#blobs.get(entry.blobId)?.size ?? 0)
        : 0;
    return {
      isFile: entry.kind === 'file',
      isDirectory: entry.kind === 'dir',
      size,
      mtime: entry.mtime,
      ...(entry.mode === undefined ? {} : { mode: entry.mode }),
    };
  }

  async readdir(path: string): Promise<readonly VfsDirent[]> {
    const normalized = normalizeAbsolute(path);
    const entry = this.entry(normalized);
    if (entry.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    const children: VfsDirent[] = [];
    for (const child of this.#entries.values()) {
      if (child.path !== normalized && dirnameNormalized(child.path) === normalized) {
        children.push({
          name: child.path.slice(child.path.lastIndexOf('/') + 1),
          isFile: child.kind === 'file',
          isDirectory: child.kind === 'dir',
          isSymbolicLink: child.kind === 'link',
        });
      }
    }
    return children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
}
