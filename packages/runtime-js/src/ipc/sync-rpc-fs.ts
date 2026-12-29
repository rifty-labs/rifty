/**
 * Child-side remote `FsSync` (ADR-0150): a supervised child worker reads the
 * single-store owner's fs over sync-RPC. Delegates each call to the owner
 * over the kernel sync-RPC ring (`KernelSyncApi`). Reads pull raw bytes
 * (binary reply) in `FS_RPC_CHUNK` slices keyed by offset (ADR-0365, ADR-0576); writes push binary
 * chunks. All calls block the child via `Atomics.wait` (inside `call`); legal
 * only in a kernel-spawned Worker. An fd's flags and position stay client-side (`fs-fd.ts`);
 * its file is the owner's, by handle ({@link SyncRpcFsSync.openFileSync}).
 */

import { assertGuestAlive, atGuestDeath } from '@riftydev/kernel/internal';
import type { FsSync, OpenFile, VfsDirent, VfsErrorCode } from '@riftydev/vfs';
import { type StoreSpace, VfsError, setStoreSpace, setWriteCount } from '@riftydev/vfs/internal';
import { assertReadRange, assertWriteRange } from '@riftydev/vfs/internal';
import { setSyncMirror } from '../builtins/fs-sync-mirror.ts';
import {
  FS_METHODS,
  FS_RPC_CHUNK,
  type FsFdRequest,
  type FsOpenForWrite,
  type FsOpenReply,
  type FsStatShape,
  type ReadFileHeadSource,
  type WriteOpener,
  decodeReadFileHead,
  encodeFsPathRequest,
  encodeFsReadRangeRequest,
  encodeFsWriteChunkRequest,
  encodeFsWriteRangeRequest,
} from './fs-rpc-protocol.ts';

/** The published in-Worker sync-call shim (`KernelSyncApi.call`). */
export type SyncCall = (method: string, payload: unknown) => unknown;
/** The published binary application-payload shim (`KernelSyncApi.callBinary`). */
export type SyncBinaryCall = (method: string, payload: Uint8Array) => unknown;

const VFS_ERROR_CODES = new Set<VfsErrorCode>([
  'ENOENT',
  'EEXIST',
  'EISDIR',
  'ENOTDIR',
  'ENOTEMPTY',
  'EPERM',
  'EINVAL',
  'EACCES',
  'EROFS',
  'EDQUOT',
  'EIO',
  'ELOOP',
  'ENXIO',
  // The owner's store names a link to follow; this realm's view follows it (ADR-0596).
  'ELINK',
]);

function restoreTransportVfsError(error: unknown): unknown {
  if (error instanceof VfsError) return error;
  if (!(error instanceof Error) || error.name !== 'VfsError') return error;
  const transported = error as Error & { code?: unknown; path?: unknown };
  if (
    typeof transported.code !== 'string' ||
    !VFS_ERROR_CODES.has(transported.code as VfsErrorCode) ||
    typeof transported.path !== 'string'
  ) {
    return error;
  }
  return new VfsError(transported.code as VfsErrorCode, transported.path, transported.message, {
    cause: error,
  });
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class SyncRpcFsSync implements FsSync, ReadFileHeadSource, WriteOpener {
  constructor(
    private readonly call: SyncCall,
    private readonly callBinary: SyncBinaryCall,
  ) {
    if (typeof call !== 'function') {
      throw new TypeError('SyncRpcFsSync: JSON call is required');
    }
    if (typeof callBinary !== 'function') {
      throw new TypeError('SyncRpcFsSync: binary callBinary is required');
    }
  }

  /** Rehydrate the owner error prototype erased by SyncRpc's JSON frame. */
  private callFs(method: string, payload: unknown): unknown {
    try {
      return this.call(method, payload);
    } catch (error) {
      throw restoreTransportVfsError(error);
    }
  }

  /** Rehydrate errors from the binary request's ordinary JSON error reply. */
  private callFsBinary(method: string, payload: Uint8Array): unknown {
    try {
      return this.callBinary(method, payload);
    } catch (error) {
      throw restoreTransportVfsError(error);
    }
  }

  /** Handles closed and not sent: the next `fs.open` takes them along, a close costs no exchange. */
  private readonly closed: number[] = [];

  openFileSync(path: string): OpenFile {
    const closed = this.takeClosed();
    return this.opened(this.callFs(FS_METHODS.open, { path, closed }) as FsOpenReply);
  }

  openForWriteSync(path: string, write: FsOpenForWrite): OpenFile | null {
    const request = { path, closed: this.takeClosed(), write };
    const reply = this.callFs(FS_METHODS.openForWrite, request) as FsOpenReply | null;
    return reply && this.opened(reply);
  }

  /** As many as fit one request, whatever the path. */
  private takeClosed(): number[] {
    return this.closed.splice(0, 10_000);
  }

  private opened({ id, ino }: FsOpenReply): OpenFile {
    const key = String(id);
    const fd = (request: DistributiveOmit<FsFdRequest, 'id'>) =>
      this.callFs(FS_METHODS.fd, { ...request, id });
    return {
      ino,
      pathSync: () => fd({ op: 'path' }) as string | null,
      readRangeSync: (position, length) => this.readRange(FS_METHODS.fdRead, key, position, length),
      writeRangeSync: (data, position) => this.writeRange(FS_METHODS.fdWrite, key, data, position),
      truncateSync: (size) => void fd({ op: 'truncate', size }),
      statSync: () => fd({ op: 'stat' }) as FsStatShape,
      utimes: (atimeMs, mtimeMs) => void fd({ op: 'utimes', atimeMs, mtimeMs }),
      chmodSync: (mode) => void fd({ op: 'chmod', mode }),
      syncFile: () => void fd({ op: 'sync' }),
      closeSync: () => void this.closed.push(id),
    };
  }

  existsSync(path: string): boolean {
    return this.callFsBinary(FS_METHODS.exists, encodeFsPathRequest(path)) as boolean;
  }

  statSync(path: string): FsStatShape {
    return this.callFsBinary(FS_METHODS.stat, encodeFsPathRequest(path)) as FsStatShape;
  }

  statSyncOrNull(path: string): FsStatShape | null {
    return this.callFsBinary(
      FS_METHODS.statOrNull,
      encodeFsPathRequest(path),
    ) as FsStatShape | null;
  }

  readdirSync(path: string): readonly VfsDirent[] {
    return this.callFs(FS_METHODS.readdir, { path }) as VfsDirent[];
  }

  readFileHeadReply(path: string): Uint8Array {
    return this.callFsBinary(FS_METHODS.readFileHead, encodeFsPathRequest(path)) as Uint8Array;
  }

  /** One `fs.readChunk`/`fs.fdRead` exchange: one owner store call, ≤ `length` bytes. */
  private readPiece(method: string, path: string, offset: number, length: number): Uint8Array {
    const piece = this.callFsBinary(method, encodeFsReadRangeRequest(path, offset, length));
    if (!(piece instanceof Uint8Array)) {
      throw new TypeError(`sync-rpc-fs: range reply for ${path} must be a Uint8Array`);
    }
    if (piece.length > length) {
      throw new Error(
        `sync-rpc-fs: oversized read for ${path} — ${piece.length} bytes exceeds the ${length} requested`,
      );
    }
    return piece;
  }

  /**
   * ADR-0576. ≤ `FS_RPC_CHUNK`: one exchange. Longer: one exchange per piece,
   * each the file at its exchange (a concurrent write may land between them).
   */
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return this.readRange(FS_METHODS.readChunk, path, position, length);
  }

  private readRange(method: string, path: string, position: number, length: number): Uint8Array {
    assertReadRange(position, length);
    if (length <= FS_RPC_CHUNK) return this.readPiece(method, path, position, length);
    const pieces: Uint8Array[] = [];
    let got = 0;
    while (got < length) {
      const want = Math.min(FS_RPC_CHUNK, length - got);
      const piece = this.readPiece(method, path, position + got, want);
      pieces.push(piece);
      got += piece.length;
      if (piece.length < want) break;
    }
    const out = new Uint8Array(got);
    let at = 0;
    for (const piece of pieces) {
      out.set(piece, at);
      at += piece.length;
    }
    return out;
  }

  readFileBytesSync(path: string): Uint8Array {
    const { size, firstChunk } = decodeReadFileHead(this.readFileHeadReply(path));
    if (size === 0) return new Uint8Array(0);
    if (size <= FS_RPC_CHUNK) return new Uint8Array(firstChunk);
    const out = new Uint8Array(size);
    out.set(firstChunk);
    let offset = firstChunk.length;
    while (offset < size) {
      const requested = Math.min(FS_RPC_CHUNK, size - offset);
      const chunk = this.readPiece(FS_METHODS.readChunk, path, offset, requested);
      // Empty chunk before the admitted size means the owner store shrank mid-read
      // (snapshot inconsistent). ADR-0150 forbids silent truncation — fail loud
      // rather than hand the caller a partial file presented as the whole thing.
      if (chunk.length === 0) {
        throw new Error(
          `sync-rpc-fs: short read for ${path} — got ${offset} of ${size} bytes (owner store changed mid-read)`,
        );
      }
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  /** One `fs.writeChunk` per ≤ `FS_RPC_CHUNK` piece: the first creates or truncates, each later one appends. */
  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    let offset = 0;
    do {
      // No bytes (`data` detached too): one empty piece, the file emptied.
      const piece =
        data.byteLength === 0 ? new Uint8Array(0) : data.subarray(offset, offset + FS_RPC_CHUNK);
      this.callFsBinary(
        FS_METHODS.writeChunk,
        encodeFsWriteChunkRequest(path, piece, offset === 0, mode),
      );
      offset += piece.byteLength;
    } while (offset < data.byteLength);
  }

  /**
   * ADR-0576 §2, one `fs.writeRange` exchange per ≤ `FS_RPC_CHUNK` piece. A longer write is several
   * pieces, the first at `position`, each next one after it: another realm reading between them sees
   * the old length or a written prefix, never bytes not written. An append (`null`) sends every piece
   * as an append: another realm's append between them lands between them, never under a later piece.
   */
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    return this.writeRange(FS_METHODS.writeRange, path, data, position);
  }

  private writeRange(
    method: string,
    path: string,
    data: Uint8Array,
    position: number | null,
  ): number {
    assertWriteRange(position);
    let at = position;
    let end = 0;
    let offset = 0;
    do {
      const piece = data.subarray(offset, offset + FS_RPC_CHUNK);
      const reply = this.callFsBinary(method, encodeFsWriteRangeRequest(path, piece, at));
      if (typeof reply !== 'number') {
        throw new TypeError(`sync-rpc-fs: range write reply for ${path} must be a number`);
      }
      end = reply;
      if (position !== null) at = end;
      offset += piece.byteLength;
    } while (offset < data.byteLength);
    return end;
  }

  /** The owner's store answers; the call blocks until its durability promise settles. */
  syncFile(path: string): undefined {
    this.callFsBinary(FS_METHODS.fsync, encodeFsPathRequest(path));
    return undefined;
  }

  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.callFs(FS_METHODS.mkdir, {
      path,
      recursive: options.recursive === true,
      mode: options.mode,
    });
  }

  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.callFs(FS_METHODS.rm, {
      path,
      recursive: options.recursive === true,
      force: options.force === true,
    });
  }

  renameSync(src: string, dst: string): void {
    this.callFs(FS_METHODS.rename, { src, dst });
  }

  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.callFs(FS_METHODS.utimes, { path, atimeMs, mtimeMs });
  }

  copyFileSync(src: string, dst: string): void {
    this.callFs(FS_METHODS.copyFile, { src, dst });
  }

  cpSync(src: string, dst: string, options?: { recursive?: boolean }): void {
    this.callFs(FS_METHODS.cp, { src, dst, recursive: options?.recursive === true });
  }

  lstatSync(path: string): FsStatShape {
    return this.callFs(FS_METHODS.lstat, { path }) as FsStatShape;
  }

  readlinkSync(path: string): string {
    return this.callFs(FS_METHODS.readlink, { path }) as string;
  }

  realpathSync(path: string): string {
    return this.callFs(FS_METHODS.realpath, { path }) as string;
  }

  symlinkSync(target: string, path: string): void {
    this.callFs(FS_METHODS.symlink, { target, path });
  }

  retainOwnerSync(path: string): void {
    this.callFs(FS_METHODS.retainOwner, { path });
  }

  chmodSync(path: string, mode: number): void {
    this.callFs(FS_METHODS.chmod, { path, mode });
  }

  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.callFs(FS_METHODS.lutimes, { path, atimeMs, mtimeMs });
  }
}

/**
 * Install a {@link SyncRpcFsSync} as this realm's GLOBAL sync mirror (ADR-0150).
 * A spawned child calls this so BOTH the module loader AND the `node:fs`
 * builtins (which read `syncMirror()`) resolve against the owner store over
 * `fs.*` RPC. Returns the installed remote VFS.
 */
export function installRemoteSyncFs(call: SyncCall, callBinary: SyncBinaryCall): SyncRpcFsSync {
  const vfs = new SyncRpcFsSync(call, callBinary);
  setSyncMirror(vfs);
  setWriteCount(() => call(FS_METHODS.writes, null) as number | null);
  setStoreSpace(() => call(FS_METHODS.space, null) as StoreSpace | null);
  // The program's view alone: `vfs` still takes its children's output into an open file.
  atGuestDeath(() => setSyncMirror(new Proxy({} as FsSync, { get: () => assertGuestAlive })));
  return vfs;
}
