/// <reference lib="webworker" />
/**
 * Prototype Replica v2 WAL binary framing, CRC32, fingerprinting, and crash-safe replay.
 */
import type { ReplicaImage } from './opfs-replica-types.ts';

export const FILE_MAGIC = new Uint8Array([0x52, 0x49, 0x46, 0x54, 0x59, 0x57, 0x4c, 0x32]); // RIFTYWL2
export const FRAME_MAGIC = 0x32465752; // RWF2
export const TRAILER_MAGIC = 0x32444e45; // END2

export const REC_DIR = 1;
export const REC_LINK = 2;
export const REC_FILE_INLINE = 3;
export const REC_FILE_REF = 4;
export const REC_DELETE = 5;
export const REC_RENAME = 6;

export const walEncoder = new TextEncoder();
const walDecoder = new TextDecoder('utf-8', { fatal: true });

// Precomputed IEEE 802.3 CRC32 table (>500 MB/s in V8, synchronous, zero WebCrypto IPC).
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array, start = 0, end = bytes.byteLength): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Fast content fingerprint for deduping identical independently-written files. */
export function contentFingerprint(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const h = crc32(bytes);
  const first =
    len >= 4
      ? ((bytes[0] as number) |
          ((bytes[1] as number) << 8) |
          ((bytes[2] as number) << 16) |
          ((bytes[3] as number) << 24)) >>>
        0
      : 0;
  const last =
    len >= 4
      ? ((bytes[len - 4] as number) |
          ((bytes[len - 3] as number) << 8) |
          ((bytes[len - 2] as number) << 16) |
          ((bytes[len - 1] as number) << 24)) >>>
        0
      : 0;
  return `${len}:${h}:${first}:${last}`;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface WalBlobLoc {
  readonly id: number;
  readonly offset: number;
  readonly size: number;
}

export interface WalEntry {
  readonly kind: 'file' | 'dir' | 'link';
  readonly path: string;
  readonly atime: number;
  readonly mtime: number;
  readonly mode?: number;
  readonly target?: string;
  readonly blobId?: number;
}

export interface LoadedWal {
  readonly entries: Map<string, WalEntry>;
  readonly images: readonly ReplicaImage[];
  readonly blobs: Map<number, WalBlobLoc>;
  readonly blobOfBuffer: WeakMap<Uint8Array, number>;
  readonly fpToBlob: Map<string, { id: number; bytes: Uint8Array<ArrayBuffer> }>;
  readonly nextBlobId: number;
  readonly validOffset: number;
}

export function emptyEntries(): Map<string, WalEntry> {
  return new Map([['/', { kind: 'dir', path: '/', atime: 0, mtime: 0, mode: 0o755 }]]);
}

export function deleteSubtree(entries: Map<string, WalEntry>, path: string): void {
  if (path !== '/') {
    const own = entries.get(path);
    if (own === undefined) return;
    if (own.kind !== 'dir') {
      entries.delete(path);
      return;
    }
  }
  const prefix = path === '/' ? '/' : `${path}/`;
  for (const key of [...entries.keys()]) {
    if (key !== '/' && (key === path || key.startsWith(prefix))) entries.delete(key);
  }
}

export function renameSubtree(entries: Map<string, WalEntry>, from: string, to: string): void {
  deleteSubtree(entries, to);
  const own = entries.get(from);
  if (own === undefined) return;
  if (own.kind !== 'dir') {
    entries.delete(from);
    entries.set(to, { ...own, path: to });
    return;
  }
  const prefix = `${from}/`;
  const moved: Array<[string, WalEntry]> = [];
  for (const [key, val] of entries) {
    if (key === from || key.startsWith(prefix)) moved.push([key, val]);
  }
  for (const [key] of moved) entries.delete(key);
  for (const [key, val] of moved) {
    const nextPath = to + key.slice(from.length);
    entries.set(nextPath, { ...val, path: nextPath });
  }
}

export function replayWal(walHandle: FileSystemSyncAccessHandle): LoadedWal {
  const size = walHandle.getSize();
  const entries = emptyEntries();
  const blobs = new Map<number, WalBlobLoc>();
  const blobBytes = new Map<number, Uint8Array<ArrayBuffer>>();
  const blobOfBuffer = new WeakMap<Uint8Array, number>();
  const fpToBlob = new Map<string, { id: number; bytes: Uint8Array<ArrayBuffer> }>();
  let nextBlobId = 1;

  if (size < FILE_MAGIC.length) {
    walHandle.truncate(0);
    walHandle.write(FILE_MAGIC, { at: 0 });
    walHandle.flush();
    return {
      entries,
      images: [],
      blobs,
      blobOfBuffer,
      fpToBlob,
      nextBlobId,
      validOffset: FILE_MAGIC.length,
    };
  }

  const raw = new Uint8Array(size);
  walHandle.read(raw, { at: 0 });
  for (let i = 0; i < FILE_MAGIC.length; i++) {
    if (raw[i] !== FILE_MAGIC[i]) {
      walHandle.truncate(0);
      walHandle.write(FILE_MAGIC, { at: 0 });
      walHandle.flush();
      return {
        entries,
        images: [],
        blobs,
        blobOfBuffer,
        fpToBlob,
        nextBlobId,
        validOffset: FILE_MAGIC.length,
      };
    }
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let pos = FILE_MAGIC.length;
  let validOffset = pos;

  while (pos + 20 <= size) {
    const magic = view.getUint32(pos, true);
    if (magic !== FRAME_MAGIC) break;
    const payloadLen = view.getUint32(pos + 4, true);
    const expectedCrc = view.getUint32(pos + 8, true);
    const payloadStart = pos + 12;
    const payloadEnd = payloadStart + payloadLen;
    if (payloadEnd + 8 > size) break;
    const trailerMagic = view.getUint32(payloadEnd, true);
    const trailerLen = view.getUint32(payloadEnd + 4, true);
    if (trailerMagic !== TRAILER_MAGIC || trailerLen !== payloadLen) break;
    if (crc32(raw, payloadStart, payloadEnd) !== expectedCrc) break;

    let c = payloadStart;
    if (c + 4 > payloadEnd) break;
    const count = view.getUint32(c, true);
    c += 4;

    let frameOk = true;
    type DecodedOp =
      | { readonly kind: 'delete'; readonly path: string }
      | { readonly kind: 'rename'; readonly from: string; readonly to: string }
      | { readonly kind: 'set'; readonly entry: WalEntry };
    const frameOps: DecodedOp[] = [];
    const frameBlobs: Array<[number, WalBlobLoc]> = [];

    for (let i = 0; i < count; i++) {
      if (c >= payloadEnd) {
        frameOk = false;
        break;
      }
      const tag = raw[c++] as number;
      if (tag === REC_DELETE) {
        if (c + 2 > payloadEnd) {
          frameOk = false;
          break;
        }
        const plen = view.getUint16(c, true);
        c += 2;
        if (c + plen > payloadEnd) {
          frameOk = false;
          break;
        }
        const path = walDecoder.decode(raw.subarray(c, c + plen));
        c += plen;
        frameOps.push({ kind: 'delete', path });
      } else if (tag === REC_RENAME) {
        if (c + 2 > payloadEnd) {
          frameOk = false;
          break;
        }
        const flen = view.getUint16(c, true);
        c += 2;
        if (c + flen + 2 > payloadEnd) {
          frameOk = false;
          break;
        }
        const from = walDecoder.decode(raw.subarray(c, c + flen));
        c += flen;
        const tlen = view.getUint16(c, true);
        c += 2;
        if (c + tlen > payloadEnd) {
          frameOk = false;
          break;
        }
        const to = walDecoder.decode(raw.subarray(c, c + tlen));
        c += tlen;
        frameOps.push({ kind: 'rename', from, to });
      } else if (tag === REC_DIR) {
        if (c + 2 > payloadEnd) {
          frameOk = false;
          break;
        }
        const plen = view.getUint16(c, true);
        c += 2;
        if (c + plen + 18 > payloadEnd) {
          frameOk = false;
          break;
        }
        const path = walDecoder.decode(raw.subarray(c, c + plen));
        c += plen;
        const atime = view.getFloat64(c, true);
        c += 8;
        const mtime = view.getFloat64(c, true);
        c += 8;
        const mode = view.getUint16(c, true);
        c += 2;
        frameOps.push({ kind: 'set', entry: { kind: 'dir', path, atime, mtime, mode } });
      } else if (tag === REC_LINK) {
        if (c + 2 > payloadEnd) {
          frameOk = false;
          break;
        }
        const plen = view.getUint16(c, true);
        c += 2;
        if (c + plen + 18 > payloadEnd) {
          frameOk = false;
          break;
        }
        const path = walDecoder.decode(raw.subarray(c, c + plen));
        c += plen;
        const atime = view.getFloat64(c, true);
        c += 8;
        const mtime = view.getFloat64(c, true);
        c += 8;
        const tlen = view.getUint16(c, true);
        c += 2;
        if (c + tlen > payloadEnd) {
          frameOk = false;
          break;
        }
        const target = walDecoder.decode(raw.subarray(c, c + tlen));
        c += tlen;
        frameOps.push({ kind: 'set', entry: { kind: 'link', path, atime, mtime, target } });
      } else if (tag === REC_FILE_INLINE) {
        if (c + 6 > payloadEnd) {
          frameOk = false;
          break;
        }
        const blobId = view.getUint32(c, true);
        c += 4;
        const plen = view.getUint16(c, true);
        c += 2;
        if (c + plen + 22 > payloadEnd) {
          frameOk = false;
          break;
        }
        const path = walDecoder.decode(raw.subarray(c, c + plen));
        c += plen;
        const atime = view.getFloat64(c, true);
        c += 8;
        const mtime = view.getFloat64(c, true);
        c += 8;
        const mode = view.getUint16(c, true);
        c += 2;
        const blen = view.getUint32(c, true);
        c += 4;
        if (c + blen > payloadEnd) {
          frameOk = false;
          break;
        }
        const fileOffset = c;
        c += blen;
        frameBlobs.push([blobId, { id: blobId, offset: fileOffset, size: blen }]);
        frameOps.push({ kind: 'set', entry: { kind: 'file', path, atime, mtime, mode, blobId } });
      } else if (tag === REC_FILE_REF) {
        if (c + 6 > payloadEnd) {
          frameOk = false;
          break;
        }
        const blobId = view.getUint32(c, true);
        c += 4;
        const plen = view.getUint16(c, true);
        c += 2;
        if (c + plen + 18 > payloadEnd) {
          frameOk = false;
          break;
        }
        const path = walDecoder.decode(raw.subarray(c, c + plen));
        c += plen;
        const atime = view.getFloat64(c, true);
        c += 8;
        const mtime = view.getFloat64(c, true);
        c += 8;
        const mode = view.getUint16(c, true);
        c += 2;
        frameOps.push({ kind: 'set', entry: { kind: 'file', path, atime, mtime, mode, blobId } });
      } else {
        frameOk = false;
        break;
      }
    }

    if (!frameOk || c !== payloadEnd) break;
    for (const op of frameOps) {
      if (op.kind === 'delete') deleteSubtree(entries, op.path);
      else if (op.kind === 'rename') renameSubtree(entries, op.from, op.to);
      else entries.set(op.entry.path, op.entry);
    }
    for (const [id, loc] of frameBlobs) {
      blobs.set(id, loc);
      if (id >= nextBlobId) nextBlobId = id + 1;
    }
    pos = payloadEnd + 8;
    validOffset = pos;
  }

  if (validOffset < size) {
    walHandle.truncate(validOffset);
    walHandle.flush();
  }

  // Materialize and index ONLY blobs referenced by live entries (zero copy/CRC on dead history).
  const images: ReplicaImage[] = [];
  for (const entry of entries.values()) {
    if (entry.path === '/') continue;
    if (entry.kind === 'dir') {
      images.push({
        kind: 'dir',
        path: entry.path,
        atime: entry.atime,
        mtime: entry.mtime,
        mode: entry.mode ?? 0o755,
      });
    } else if (entry.kind === 'link') {
      images.push({
        kind: 'link',
        path: entry.path,
        atime: entry.atime,
        mtime: entry.mtime,
        target: entry.target ?? '',
      });
    } else if (entry.blobId !== undefined) {
      let bytes = blobBytes.get(entry.blobId);
      if (bytes === undefined) {
        const loc = blobs.get(entry.blobId);
        if (!loc) continue;
        bytes = new Uint8Array(raw.subarray(loc.offset, loc.offset + loc.size));
        blobBytes.set(entry.blobId, bytes);
        blobOfBuffer.set(bytes, entry.blobId);
        fpToBlob.set(contentFingerprint(bytes), { id: entry.blobId, bytes });
      }
      images.push({
        kind: 'file',
        path: entry.path,
        atime: entry.atime,
        mtime: entry.mtime,
        mode: entry.mode ?? 0o644,
        bytes,
      });
    }
  }
  return { entries, images, blobs, blobOfBuffer, fpToBlob, nextBlobId, validOffset };
}
