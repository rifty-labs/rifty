/**
 * Shared `fs.*` sync-RPC protocol (ADR-0150): child CLI worker reads the
 * store owner's fs over sync-RPC. Owner serves these methods
 * on the kernel dispatcher; the child's SyncRpcFsSync calls them. Reads/writes
 * chunk under the 1 MiB SAB ring (ADR-0084 #19): ADR-0365 read heads and
 * continuation replies are raw bytes (binary frame). ADR-0366 carries five
 * hot read/probe requests as binary path/range bodies; ADR-0576 §2's range write
 * and the whole-file write's chunks are binary bodies too.
 */

import type { FsSync, OpenFile } from '@riftydev/vfs';

/** Raw bytes per chunk: one piece + its header and path fit the 1 MiB ring. */
export const FS_RPC_CHUNK = 256 * 1024;
const READ_HEAD_HEADER_BYTES = 8;
const READ_RANGE_HEADER_BYTES = 16;
const WRITE_HEADER_BYTES = 12;
/** Before a program's. */
const { parse, stringify } = JSON;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export const FS_METHODS = {
  exists: 'fs.exists',
  stat: 'fs.stat',
  statOrNull: 'fs.statOrNull',
  readdir: 'fs.readdir',
  readFileHead: 'fs.readFileHead',
  readChunk: 'fs.readChunk',
  writeChunk: 'fs.writeChunk',
  writeRange: 'fs.writeRange',
  fsync: 'fs.fsync',
  mkdir: 'fs.mkdir',
  rm: 'fs.rm',
  rename: 'fs.rename',
  utimes: 'fs.utimes',
  copyFile: 'fs.copyFile',
  cp: 'fs.cp',
  lstat: 'fs.lstat',
  readlink: 'fs.readlink',
  realpath: 'fs.realpath',
  symlink: 'fs.symlink',
  chmod: 'fs.chmod',
  retainOwner: 'fs.retainOwner',
  lutimes: 'fs.lutimes',
  open: 'fs.open',
  openForWrite: 'fs.openForWrite',
  fdRead: 'fs.fdRead',
  fdWrite: 'fs.fdWrite',
  fd: 'fs.fd',
  /** How often the store was written (ADR-0701). */
  writes: 'fs.writes',
  /** The room the store has (ADR-0443, correction 2026-12-29). */
  space: 'fs.space',
} as const;

/** open(2) for writing, what its file takes: the rest of the flags is the caller's fd's. */
export interface FsOpenForWrite {
  readonly create: boolean;
  /** Only with `create`. */
  readonly exclusive: boolean;
  readonly truncate: boolean;
  /** Of a file it makes. */
  readonly mode: number;
}

/** `fs.open`: `closed` = the caller's handles closed since its last open (ADR-0645). */
export interface FsOpenRequest {
  readonly path: string;
  readonly closed: readonly number[];
}
/**
 * `fs.openForWrite`: the look, the create or the truncate, and the open; `null` = a link is on the path, or
 * (a relay's answer) no writable mount shows it: nothing changed, the separate calls answer. Any refusal is
 * the answer itself. Its own method: an owner of an older build refuses it, `fs.open` would drop `write`.
 */
export interface FsOpenForWriteRequest extends FsOpenRequest {
  readonly write: FsOpenForWrite;
}
export interface FsOpenReply {
  readonly id: number;
  readonly ino: number;
}
/** `fs.fd`: a call by handle that carries no file bytes. `fs.fdRead`/`fs.fdWrite`: the range bodies, the id as their path. */
export type FsFdRequest = { readonly id: number } & (
  | { readonly op: 'path' | 'stat' | 'sync' }
  | { readonly op: 'truncate'; readonly size: number }
  | { readonly op: 'utimes'; readonly atimeMs: number; readonly mtimeMs: number }
  | { readonly op: 'chmod'; readonly mode: number }
);

export type FsStatShape = import('@riftydev/vfs').FsStat;

export interface FsReadHead {
  readonly size: number;
  readonly firstChunk: Uint8Array;
}

export interface FsReadRangeRequest {
  readonly path: string;
  readonly offset: number;
  readonly length: number;
}

/** ADR-0366 path-only application payload. */
export function encodeFsPathRequest(path: string): Uint8Array {
  return UTF8_ENCODER.encode(path);
}

/** Decode an owned binary path request. */
export function decodeFsPathRequest(payload: Uint8Array): { readonly path: string } {
  try {
    return { path: UTF8_DECODER.decode(payload) };
  } catch {
    throw new TypeError('fs binary path must be valid UTF-8');
  }
}

/** ADR-0366 f64LE offset + f64LE length + UTF-8 path payload. */
export function encodeFsReadRangeRequest(path: string, offset: number, length: number): Uint8Array {
  const pathBytes = UTF8_ENCODER.encode(path);
  const payload = new Uint8Array(READ_RANGE_HEADER_BYTES + pathBytes.byteLength);
  const view = new DataView(payload.buffer);
  view.setFloat64(0, offset, true);
  view.setFloat64(8, length, true);
  payload.set(pathBytes, READ_RANGE_HEADER_BYTES);
  return payload;
}

/** Validate a binary range before the owner VFS is touched. */
export function decodeFsReadRangeRequest(payload: Uint8Array): FsReadRangeRequest {
  if (payload.byteLength < READ_RANGE_HEADER_BYTES) {
    throw new TypeError(
      `fs binary range must contain a 16-byte header; got ${payload.byteLength} bytes`,
    );
  }
  const view = new DataView(payload.buffer, payload.byteOffset, READ_RANGE_HEADER_BYTES);
  const offset = view.getFloat64(0, true);
  const length = view.getFloat64(8, true);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new TypeError(
      `fs binary range offset must be a non-negative safe integer; got ${offset}`,
    );
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new TypeError(
      `fs binary range length must be a non-negative safe integer; got ${length}`,
    );
  }
  if (length > FS_RPC_CHUNK) {
    throw new TypeError(`fs binary range length must not exceed FS_RPC_CHUNK (${FS_RPC_CHUNK})`);
  }
  let path: string;
  try {
    path = UTF8_DECODER.decode(payload.subarray(READ_RANGE_HEADER_BYTES));
  } catch {
    throw new TypeError('fs binary range path must be valid UTF-8');
  }
  return { path, offset, length };
}

export interface FsWriteRangeRequest {
  readonly path: string;
  readonly position: number | null;
  readonly data: Uint8Array;
}

export interface FsWriteChunkRequest {
  readonly path: string;
  /** The first piece creates or truncates, with `mode`; a later piece appends. */
  readonly truncate: boolean;
  readonly mode: number | undefined;
  readonly data: Uint8Array;
}

/** A binary write body: f64LE head + u32LE path length + UTF-8 path + ≤ `FS_RPC_CHUNK` bytes. */
function encodeWrite(path: string, data: Uint8Array, head: number): Uint8Array {
  const pathBytes = UTF8_ENCODER.encode(path);
  const payload = new Uint8Array(WRITE_HEADER_BYTES + pathBytes.byteLength + data.byteLength);
  const view = new DataView(payload.buffer);
  view.setFloat64(0, head, true);
  view.setUint32(8, pathBytes.byteLength, true);
  payload.set(pathBytes, WRITE_HEADER_BYTES);
  payload.set(data, WRITE_HEADER_BYTES + pathBytes.byteLength);
  return payload;
}

/** Validate a binary write body before the owner VFS is touched; `data` is a view of the payload. */
function decodeWrite(payload: Uint8Array): {
  readonly head: number;
  readonly path: string;
  readonly data: Uint8Array;
} {
  if (payload.byteLength < WRITE_HEADER_BYTES) {
    throw new TypeError(
      `fs binary write must contain a 12-byte header; got ${payload.byteLength} bytes`,
    );
  }
  const view = new DataView(payload.buffer, payload.byteOffset, WRITE_HEADER_BYTES);
  const dataStart = WRITE_HEADER_BYTES + view.getUint32(8, true);
  if (dataStart > payload.byteLength) {
    throw new TypeError('fs binary write path overruns its payload');
  }
  const data = payload.subarray(dataStart);
  if (data.byteLength > FS_RPC_CHUNK) {
    throw new TypeError(`fs binary write must not exceed FS_RPC_CHUNK (${FS_RPC_CHUNK})`);
  }
  let path: string;
  try {
    path = UTF8_DECODER.decode(payload.subarray(WRITE_HEADER_BYTES, dataStart));
  } catch {
    throw new TypeError('fs binary write path must be valid UTF-8');
  }
  return { head: view.getFloat64(0, true), path, data };
}

/** ADR-0576 §2: head = position, -1 = `null` (the end). */
export function encodeFsWriteRangeRequest(
  path: string,
  data: Uint8Array,
  position: number | null,
): Uint8Array {
  return encodeWrite(path, data, position ?? -1);
}

export function decodeFsWriteRangeRequest(payload: Uint8Array): FsWriteRangeRequest {
  const { head: at, path, data } = decodeWrite(payload);
  if (at !== -1 && (!Number.isSafeInteger(at) || at < 0)) {
    throw new TypeError(
      `fs binary range write position must be -1 or a safe integer >= 0; got ${at}`,
    );
  }
  return { path, position: at === -1 ? null : at, data };
}

/**
 * `fs.writeChunk`: head -1 = a later piece (appends); else the first piece's create mode, NaN = none.
 * The path is a JSON string: a lone surrogate names the file the JSON requests (rename, rm) name.
 */
export function encodeFsWriteChunkRequest(
  path: string,
  data: Uint8Array,
  first: boolean,
  mode: number | undefined,
): Uint8Array {
  return encodeWrite(stringify(path), data, first ? (mode ?? Number.NaN) : -1);
}

export function decodeFsWriteChunkRequest(payload: Uint8Array): FsWriteChunkRequest {
  const { head, path: text, data } = decodeWrite(payload);
  if (head !== -1 && !Number.isNaN(head) && head >>> 0 !== head) {
    throw new TypeError(`fs binary write chunk head must be -1, NaN or a uint32 mode; got ${head}`);
  }
  let path: unknown;
  try {
    path = parse(text);
  } catch {
    path = undefined;
  }
  if (typeof path !== 'string')
    throw new TypeError('fs binary write chunk path must be a JSON string');
  return { path, truncate: head !== -1, mode: head >= 0 ? head : undefined, data };
}

/** ADR-0365: encode total size + exact first chunk as one binary reply. */
export function encodeReadFileHead(bytes: Uint8Array): Uint8Array {
  const firstChunk = bytes.subarray(0, FS_RPC_CHUNK);
  const reply = new Uint8Array(READ_HEAD_HEADER_BYTES + firstChunk.length);
  new DataView(reply.buffer).setFloat64(0, bytes.length, true);
  reply.set(firstChunk, READ_HEAD_HEADER_BYTES);
  return reply;
}

/** Validate ADR-0365's complete head before the caller allocates output. */
export function decodeReadFileHead(value: unknown): FsReadHead {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError('sync-rpc-fs: read head reply must be a Uint8Array');
  }
  if (value.length < READ_HEAD_HEADER_BYTES) {
    throw new TypeError(
      `sync-rpc-fs: read head reply is ${value.length} bytes; expected an 8-byte header`,
    );
  }
  const size = new DataView(value.buffer, value.byteOffset, READ_HEAD_HEADER_BYTES).getFloat64(
    0,
    true,
  );
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new TypeError(`sync-rpc-fs: read head reply has invalid total size ${String(size)}`);
  }
  const firstChunk = value.subarray(READ_HEAD_HEADER_BYTES);
  const expectedLength = Math.min(size, FS_RPC_CHUNK);
  if (firstChunk.length !== expectedLength) {
    throw new TypeError(
      `sync-rpc-fs: read head reply body is ${firstChunk.length} bytes; expected ${expectedLength} for total size ${size}`,
    );
  }
  return { size, firstChunk };
}

/** Encode bytes to base64 (JSON-safe). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] as number);
  return btoa(bin);
}

/** Decode base64 to bytes. */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * A VFS that answers one ADR-0365 head request with one upstream request. A
 * nested-Worker relay serving such a VFS forwards it instead of a whole-file
 * read. Continuations forward through `FsSync.readFileRangeSync` (ADR-0576).
 */
export interface ReadFileHeadSource {
  /** Exact `fs.readFileHead` reply bytes: f64LE total size + first chunk. */
  readFileHeadReply(path: string): Uint8Array;
}

/** A view of a remote store: `fs.openForWrite` goes to it as one exchange. */
export interface WriteOpener {
  openForWriteSync(path: string, write: FsOpenForWrite): OpenFile | null;
}

/** `vfs`'s file at `path` opened for writing in one call; `null`: the separate calls answer. */
export function openForWrite(vfs: FsSync, path: string, write: FsOpenForWrite): OpenFile | null {
  return isWriteOpener(vfs) ? vfs.openForWriteSync(path, write) : null;
}

export function isWriteOpener(vfs: FsSync): vfs is FsSync & WriteOpener {
  return typeof (vfs as Partial<WriteOpener>).openForWriteSync === 'function';
}

function isReadFileHeadSource(vfs: FsSync): vfs is FsSync & ReadFileHeadSource {
  return typeof (vfs as Partial<ReadFileHeadSource>).readFileHeadReply === 'function';
}

/** `fs.readFileHead` reply for `vfs`: forwarded when it can, else one current full read. */
export function readFileHeadReplyOf(vfs: FsSync, path: string): Uint8Array {
  if (isReadFileHeadSource(vfs)) return vfs.readFileHeadReply(path);
  return encodeReadFileHead(vfs.readFileBytesSync(path));
}
