/**
 * Binary codecs for writeChunk, compound open/mkdirp, and multi-op fs.batch sync-RPCs.
 */
import type { VfsMutationIntent } from '@riftydev/vfs';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export const OPEN_FLAG_CREATE = 1;
export const OPEN_FLAG_EXCL = 2;
export const OPEN_FLAG_TRUNC = 4;
export const OPEN_FLAG_APPEND = 8;
export const OPEN_FLAG_DIRECTORY = 16;
export const OPEN_FLAG_NOFOLLOW = 32;
export const OPEN_FLAG_WRITABLE = 64;

export interface FsWriteChunkBinaryRequest {
  readonly path: string;
  readonly offset: number;
  readonly truncate: boolean;
  readonly mode?: number;
  readonly data: Uint8Array;
}

const WRITE_CHUNK_HEADER_BYTES = 16;

export function encodeFsWriteChunkRequest(
  path: string,
  data: Uint8Array,
  offset: number,
  truncate: boolean,
  mode?: number,
): Uint8Array {
  const pathBytes = UTF8_ENCODER.encode(path);
  const out = new Uint8Array(WRITE_CHUNK_HEADER_BYTES + pathBytes.byteLength + data.byteLength);
  const view = new DataView(out.buffer);
  out[0] = (truncate ? 1 : 0) | (mode !== undefined ? 2 : 0);
  view.setUint16(2, mode ?? 0, true);
  view.setUint32(4, pathBytes.byteLength, true);
  view.setFloat64(8, offset, true);
  out.set(pathBytes, WRITE_CHUNK_HEADER_BYTES);
  out.set(data, WRITE_CHUNK_HEADER_BYTES + pathBytes.byteLength);
  return out;
}

export function decodeFsWriteChunkRequest(payload: Uint8Array): FsWriteChunkBinaryRequest {
  if (payload.byteLength < WRITE_CHUNK_HEADER_BYTES) {
    throw new TypeError('fs binary writeChunk must contain a 16-byte header');
  }
  const view = new DataView(payload.buffer, payload.byteOffset, WRITE_CHUNK_HEADER_BYTES);
  const flags = payload[0] as number;
  const truncate = (flags & 1) !== 0;
  const hasMode = (flags & 2) !== 0;
  const mode = hasMode ? view.getUint16(2, true) : undefined;
  const pathLen = view.getUint32(4, true);
  const offset = view.getFloat64(8, true);
  const dataStart = WRITE_CHUNK_HEADER_BYTES + pathLen;
  if (dataStart > payload.byteLength) {
    throw new TypeError('fs binary writeChunk path overruns payload');
  }
  const path = UTF8_DECODER.decode(payload.subarray(WRITE_CHUNK_HEADER_BYTES, dataStart));
  const data = payload.subarray(dataStart);
  return { path, offset, truncate, ...(mode !== undefined ? { mode } : {}), data };
}

export interface FsOpenBinaryRequest {
  readonly path: string;
  readonly flags: number;
  readonly mode: number;
}

export function encodeFsOpenRequest(path: string, flags: number, mode: number): Uint8Array {
  const pathBytes = UTF8_ENCODER.encode(path);
  const out = new Uint8Array(4 + pathBytes.byteLength);
  const view = new DataView(out.buffer);
  out[0] = flags & 0xff;
  view.setUint16(2, mode & 0xffff, true);
  out.set(pathBytes, 4);
  return out;
}

export function decodeFsOpenRequest(payload: Uint8Array): FsOpenBinaryRequest {
  if (payload.byteLength < 4) throw new TypeError('fs binary open must contain a 4-byte header');
  const view = new DataView(payload.buffer, payload.byteOffset, 4);
  const flags = payload[0] as number;
  const mode = view.getUint16(2, true);
  const path = UTF8_DECODER.decode(payload.subarray(4));
  return { path, flags, mode };
}

export interface FsMkdirpBinaryRequest {
  readonly path: string;
  readonly mode: number;
}

export function encodeFsMkdirpRequest(path: string, mode: number): Uint8Array {
  const pathBytes = UTF8_ENCODER.encode(path);
  const out = new Uint8Array(2 + pathBytes.byteLength);
  new DataView(out.buffer).setUint16(0, mode & 0xffff, true);
  out.set(pathBytes, 2);
  return out;
}

export function decodeFsMkdirpRequest(payload: Uint8Array): FsMkdirpBinaryRequest {
  if (payload.byteLength < 2) throw new TypeError('fs binary mkdirp must contain a 2-byte header');
  const mode = new DataView(payload.buffer, payload.byteOffset, 2).getUint16(0, true);
  const path = UTF8_DECODER.decode(payload.subarray(2));
  return { path, mode };
}

export type FsBatchOp =
  | {
      readonly op: 'mkdir';
      readonly path: string;
      readonly recursive: boolean;
      readonly mode: number;
    }
  | {
      readonly op: 'writeFile';
      readonly path: string;
      readonly data: Uint8Array;
      readonly mode: number;
    }
  | {
      readonly op: 'writeRange';
      readonly path: string;
      readonly data: Uint8Array;
      readonly position: number | null;
    }
  | { readonly op: 'copyFile'; readonly src: string; readonly dst: string; readonly excl?: boolean }
  | { readonly op: 'symlink'; readonly target: string; readonly path: string }
  | { readonly op: 'rename'; readonly src: string; readonly dst: string }
  | { readonly op: 'chmod'; readonly path: string; readonly mode: number }
  | {
      readonly op: 'utimes';
      readonly path: string;
      readonly atimeMs: number;
      readonly mtimeMs: number;
    }
  | { readonly op: 'unlink'; readonly path: string }
  | { readonly op: 'open'; readonly path: string; readonly flags: number; readonly mode: number };

export type FsBatchItemReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: string; readonly path: string; readonly message: string };

const TAG_MKDIR = 1;
const TAG_WRITE_FILE = 2;
const TAG_WRITE_RANGE = 3;
const TAG_COPY_FILE = 4;
const TAG_SYMLINK = 5;
const TAG_RENAME = 6;
const TAG_CHMOD = 7;
const TAG_UTIMES = 8;
const TAG_UNLINK = 9;
const TAG_OPEN = 10;

export function encodeFsBatchRequest(ops: readonly FsBatchOp[]): Uint8Array {
  const parts: Array<{
    tag: number;
    a: Uint8Array;
    b?: Uint8Array;
    n1?: number;
    n2?: number;
    f1?: number;
    f2?: number;
    data?: Uint8Array;
  }> = [];
  let total = 4;
  for (const item of ops) {
    switch (item.op) {
      case 'mkdir': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_MKDIR, a, n1: item.recursive ? 1 : 0, n2: item.mode });
        total += 1 + 1 + 2 + 2 + a.byteLength;
        break;
      }
      case 'writeFile': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_WRITE_FILE, a, n1: item.mode, data: item.data });
        total += 1 + 2 + 2 + a.byteLength + 4 + item.data.byteLength;
        break;
      }
      case 'writeRange': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_WRITE_RANGE, a, f1: item.position ?? -1, data: item.data });
        total += 1 + 8 + 2 + a.byteLength + 4 + item.data.byteLength;
        break;
      }
      case 'copyFile': {
        const a = UTF8_ENCODER.encode(item.src);
        const b = UTF8_ENCODER.encode(item.dst);
        parts.push({ tag: TAG_COPY_FILE, a, b, n1: item.excl ? 1 : 0 });
        total += 1 + 1 + 2 + a.byteLength + 2 + b.byteLength;
        break;
      }
      case 'symlink': {
        const a = UTF8_ENCODER.encode(item.target);
        const b = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_SYMLINK, a, b });
        total += 1 + 2 + a.byteLength + 2 + b.byteLength;
        break;
      }
      case 'rename': {
        const a = UTF8_ENCODER.encode(item.src);
        const b = UTF8_ENCODER.encode(item.dst);
        parts.push({ tag: TAG_RENAME, a, b });
        total += 1 + 2 + a.byteLength + 2 + b.byteLength;
        break;
      }
      case 'chmod': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_CHMOD, a, n1: item.mode });
        total += 1 + 2 + 2 + a.byteLength;
        break;
      }
      case 'utimes': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_UTIMES, a, f1: item.atimeMs, f2: item.mtimeMs });
        total += 1 + 16 + 2 + a.byteLength;
        break;
      }
      case 'unlink': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_UNLINK, a });
        total += 1 + 2 + a.byteLength;
        break;
      }
      case 'open': {
        const a = UTF8_ENCODER.encode(item.path);
        parts.push({ tag: TAG_OPEN, a, n1: item.flags, n2: item.mode });
        total += 1 + 1 + 2 + 2 + a.byteLength;
        break;
      }
    }
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, parts.length, true);
  let c = 4;
  for (const p of parts) {
    out[c++] = p.tag;
    if (p.tag === TAG_MKDIR || p.tag === TAG_OPEN) {
      out[c++] = (p.n1 ?? 0) & 0xff;
      view.setUint16(c, (p.n2 ?? 0) & 0xffff, true);
      c += 2;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
    } else if (p.tag === TAG_WRITE_FILE) {
      view.setUint16(c, (p.n1 ?? 0) & 0xffff, true);
      c += 2;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
      const d = p.data as Uint8Array;
      view.setUint32(c, d.byteLength, true);
      c += 4;
      out.set(d, c);
      c += d.byteLength;
    } else if (p.tag === TAG_WRITE_RANGE) {
      view.setFloat64(c, p.f1 ?? -1, true);
      c += 8;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
      const d = p.data as Uint8Array;
      view.setUint32(c, d.byteLength, true);
      c += 4;
      out.set(d, c);
      c += d.byteLength;
    } else if (p.tag === TAG_COPY_FILE) {
      const b = p.b as Uint8Array;
      out[c++] = (p.n1 ?? 0) & 1;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
      view.setUint16(c, b.byteLength, true);
      c += 2;
      out.set(b, c);
      c += b.byteLength;
    } else if (p.tag === TAG_SYMLINK || p.tag === TAG_RENAME) {
      const b = p.b as Uint8Array;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
      view.setUint16(c, b.byteLength, true);
      c += 2;
      out.set(b, c);
      c += b.byteLength;
    } else if (p.tag === TAG_CHMOD) {
      view.setUint16(c, (p.n1 ?? 0) & 0xffff, true);
      c += 2;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
    } else if (p.tag === TAG_UTIMES) {
      view.setFloat64(c, p.f1 ?? 0, true);
      c += 8;
      view.setFloat64(c, p.f2 ?? 0, true);
      c += 8;
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
    } else {
      view.setUint16(c, p.a.byteLength, true);
      c += 2;
      out.set(p.a, c);
      c += p.a.byteLength;
    }
  }
  return out;
}

export function decodeFsBatchRequest(payload: Uint8Array): { readonly ops: readonly FsBatchOp[] } {
  if (payload.byteLength < 4) throw new TypeError('fs binary batch must contain a 4-byte count');
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const count = view.getUint32(0, true);
  let c = 4;
  const ops: FsBatchOp[] = [];
  for (let i = 0; i < count; i++) {
    const tag = payload[c++] as number;
    if (tag === TAG_MKDIR) {
      const recursive = payload[c++] !== 0;
      const mode = view.getUint16(c, true);
      c += 2;
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      ops.push({ op: 'mkdir', path, recursive, mode });
    } else if (tag === TAG_WRITE_FILE) {
      const mode = view.getUint16(c, true);
      c += 2;
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      const dlen = view.getUint32(c, true);
      c += 4;
      const data = payload.subarray(c, c + dlen);
      c += dlen;
      ops.push({ op: 'writeFile', path, data, mode });
    } else if (tag === TAG_WRITE_RANGE) {
      const at = view.getFloat64(c, true);
      c += 8;
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      const dlen = view.getUint32(c, true);
      c += 4;
      const data = payload.subarray(c, c + dlen);
      c += dlen;
      ops.push({ op: 'writeRange', path, data, position: at === -1 ? null : at });
    } else if (tag === TAG_COPY_FILE) {
      const excl = payload[c++] !== 0;
      const alen = view.getUint16(c, true);
      c += 2;
      const a = UTF8_DECODER.decode(payload.subarray(c, c + alen));
      c += alen;
      const blen = view.getUint16(c, true);
      c += 2;
      const b = UTF8_DECODER.decode(payload.subarray(c, c + blen));
      c += blen;
      ops.push({ op: 'copyFile', src: a, dst: b, excl });
    } else if (tag === TAG_SYMLINK || tag === TAG_RENAME) {
      const alen = view.getUint16(c, true);
      c += 2;
      const a = UTF8_DECODER.decode(payload.subarray(c, c + alen));
      c += alen;
      const blen = view.getUint16(c, true);
      c += 2;
      const b = UTF8_DECODER.decode(payload.subarray(c, c + blen));
      c += blen;
      if (tag === TAG_SYMLINK) ops.push({ op: 'symlink', target: a, path: b });
      else ops.push({ op: 'rename', src: a, dst: b });
    } else if (tag === TAG_CHMOD) {
      const mode = view.getUint16(c, true);
      c += 2;
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      ops.push({ op: 'chmod', path, mode });
    } else if (tag === TAG_UTIMES) {
      const atimeMs = view.getFloat64(c, true);
      c += 8;
      const mtimeMs = view.getFloat64(c, true);
      c += 8;
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      ops.push({ op: 'utimes', path, atimeMs, mtimeMs });
    } else if (tag === TAG_UNLINK) {
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      ops.push({ op: 'unlink', path });
    } else if (tag === TAG_OPEN) {
      const flags = payload[c++] as number;
      const mode = view.getUint16(c, true);
      c += 2;
      const len = view.getUint16(c, true);
      c += 2;
      const path = UTF8_DECODER.decode(payload.subarray(c, c + len));
      c += len;
      ops.push({ op: 'open', path, flags, mode });
    } else {
      throw new TypeError(`Unknown fs batch tag: ${tag}`);
    }
  }
  return { ops };
}

export function batchOpIntent(item: FsBatchOp): VfsMutationIntent | null {
  switch (item.op) {
    case 'mkdir':
      return { kind: 'mkdir', path: item.path };
    case 'writeFile':
    case 'writeRange':
      return { kind: 'write', path: item.path };
    case 'copyFile':
      return { kind: 'copy', sourcePath: item.src, targetPath: item.dst };
    case 'symlink':
      return { kind: 'symlink', path: item.path };
    case 'rename':
      return { kind: 'rename', sourcePath: item.src, targetPath: item.dst };
    case 'chmod':
      return { kind: 'chmod', path: item.path };
    case 'utimes':
      return { kind: 'utimes', path: item.path };
    case 'unlink':
      return { kind: 'rm', path: item.path };
    case 'open':
      return (item.flags & (OPEN_FLAG_CREATE | OPEN_FLAG_TRUNC)) !== 0
        ? { kind: 'write', path: item.path }
        : null;
  }
}
