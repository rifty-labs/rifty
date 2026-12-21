/**
 * Worker-side lock-free mirror over `SharedVfsBuffers`.
 *
 * Every read/metadata method checks `META_GEN` and `META_HEAD` atomically (~10 ns on
 * steady state), replays only new delta records when the Owner has mutated, and
 * answers directly from the local tree + `contentSab` with zero IPC round trips.
 */
import { VfsError, linkAt } from './errors.ts';
import { assertReadRange } from './fs-sync.ts';
import { normalizeAbsolute } from './path.ts';
import {
  FLAG_HAS_PARENT_MTIME,
  FLAG_READONLY,
  HEADER_BYTES,
  IDX_ACTIVE,
  IDX_CONTENT_GEN,
  IDX_META_GEN,
  IDX_META_HEAD,
  IDX_SEQ,
  type MirrorDirNode,
  type MirrorFileNode,
  type MirrorNode,
  OP_DEL,
  OP_PUT_DIR,
  OP_PUT_FILE,
  OP_PUT_LINK,
  OP_RENAME,
  OP_SET_META,
  type SharedVfsBuffers,
  align8,
  makeMirrorDir,
  mirrorStatOf,
} from './shm-mirror-layout.ts';
import type { FsStat } from './stat-metadata.ts';
import type { VfsDirent } from './types.ts';

const {
  Uint8Array: Uint8ArrayCtor,
  Int32Array: Int32ArrayCtor,
  DataView: DataViewCtor,
  Object: ObjectCtor,
} = globalThis;
const atomicLoad = Atomics.load.bind(Atomics);
const atomicWait = Atomics.wait.bind(Atomics);
const utf8Decoder = new TextDecoder('utf-8');

export class ShmVfsMirrorClient {
  private readonly ctrl: Int32Array;
  private readonly metaBytes: Uint8Array;
  private readonly contentBytes: Uint8Array;
  private localGen = -1;
  private localHead = HEADER_BYTES;
  private active = false;
  private root: MirrorDirNode = makeMirrorDir();

  constructor(buffers: SharedVfsBuffers) {
    this.ctrl = new Int32ArrayCtor(buffers.meta, 0, HEADER_BYTES >> 2);
    this.metaBytes = new Uint8ArrayCtor(buffers.meta);
    this.contentBytes = new Uint8ArrayCtor(buffers.content);
  }

  /** Ensure local mirror reflects the Owner's latest committed epoch. Returns false if mirror is disabled. */
  sync(): boolean {
    const gen = atomicLoad(this.ctrl, IDX_META_GEN);
    const head = atomicLoad(this.ctrl, IDX_META_HEAD);
    if ((gen & 1) === 0 && gen === this.localGen && head === this.localHead) {
      return this.active;
    }
    return this.syncSlow();
  }

  private syncSlow(): boolean {
    for (let attempt = 0; attempt < 64; attempt++) {
      const gen1 = atomicLoad(this.ctrl, IDX_META_GEN);
      if ((gen1 & 1) !== 0) {
        try {
          atomicWait(this.ctrl, IDX_META_GEN, gen1, 50);
        } catch {
          // Non-worker realm (e.g. unit test main thread): cannot Atomics.wait.
        }
        continue;
      }
      if (atomicLoad(this.ctrl, IDX_ACTIVE) === 0) {
        this.active = false;
        return false;
      }
      const head = atomicLoad(this.ctrl, IDX_META_HEAD);
      const reset = gen1 !== this.localGen || head < this.localHead;
      const start = reset ? HEADER_BYTES : this.localHead;
      const len = head - start;
      let copy: Uint8Array | null = null;
      if (len > 0) {
        copy = new Uint8ArrayCtor(len);
        copy.set(this.metaBytes.subarray(start, head));
      }
      const gen2 = atomicLoad(this.ctrl, IDX_META_GEN);
      if (gen2 !== gen1) continue;

      if (reset) {
        this.root = makeMirrorDir();
        this.localHead = HEADER_BYTES;
        this.localGen = gen1;
      }
      if (copy !== null) this.applyChunk(copy);
      this.localHead = head;
      this.localGen = gen1;
      this.active = true;
      return true;
    }
    return false;
  }

  private applyChunk(buf: Uint8Array): void {
    const v = new DataViewCtor(buf.buffer, buf.byteOffset, buf.byteLength);
    let at = 0;
    const end = buf.byteLength;
    while (at < end) {
      const op = v.getUint8(at);
      const flags = v.getUint8(at + 1);
      if (op === OP_PUT_FILE) {
        const pathLen = v.getUint16(at + 2, true);
        const mode = v.getInt32(at + 4, true);
        const ino = v.getInt32(at + 8, true);
        const contentOffset = v.getInt32(at + 12, true);
        const contentLen = v.getInt32(at + 16, true);
        const size = v.getFloat64(at + 24, true);
        const mtime = v.getFloat64(at + 32, true);
        const atime = v.getFloat64(at + 40, true);
        const ctime = v.getFloat64(at + 48, true);
        const birthtime = v.getFloat64(at + 56, true);
        const parentMtime = v.getFloat64(at + 64, true);
        const path = utf8Decoder.decode(buf.subarray(at + 72, at + 72 + pathLen));
        this.putFile(
          path,
          mode,
          ino,
          size,
          mtime,
          atime,
          ctime,
          birthtime,
          contentOffset,
          contentLen,
          (flags & FLAG_HAS_PARENT_MTIME) !== 0 ? parentMtime : -1,
          (flags & FLAG_READONLY) !== 0,
        );
        at += align8(72 + pathLen);
      } else if (op === OP_PUT_DIR) {
        const pathLen = v.getUint16(at + 2, true);
        const mode = v.getInt32(at + 4, true);
        const ino = v.getInt32(at + 8, true);
        const mtime = v.getFloat64(at + 16, true);
        const atime = v.getFloat64(at + 24, true);
        const ctime = v.getFloat64(at + 32, true);
        const birthtime = v.getFloat64(at + 40, true);
        const parentMtime = v.getFloat64(at + 48, true);
        const path = utf8Decoder.decode(buf.subarray(at + 56, at + 56 + pathLen));
        this.putDir(
          path,
          mode,
          ino,
          mtime,
          atime,
          ctime,
          birthtime,
          (flags & FLAG_HAS_PARENT_MTIME) !== 0 ? parentMtime : -1,
          (flags & FLAG_READONLY) !== 0,
        );
        at += align8(56 + pathLen);
      } else if (op === OP_PUT_LINK) {
        const pathLen = v.getUint16(at + 2, true);
        const targetLen = v.getUint32(at + 4, true);
        const mode = v.getInt32(at + 8, true);
        const ino = v.getInt32(at + 12, true);
        const size = v.getFloat64(at + 16, true);
        const mtime = v.getFloat64(at + 24, true);
        const atime = v.getFloat64(at + 32, true);
        const ctime = v.getFloat64(at + 40, true);
        const birthtime = v.getFloat64(at + 48, true);
        const parentMtime = v.getFloat64(at + 56, true);
        const path = utf8Decoder.decode(buf.subarray(at + 64, at + 64 + pathLen));
        const target = utf8Decoder.decode(
          buf.subarray(at + 64 + pathLen, at + 64 + pathLen + targetLen),
        );
        this.putLink(
          path,
          target,
          mode,
          ino,
          size,
          mtime,
          atime,
          ctime,
          birthtime,
          (flags & FLAG_HAS_PARENT_MTIME) !== 0 ? parentMtime : -1,
          (flags & FLAG_READONLY) !== 0,
        );
        at += align8(64 + pathLen + targetLen);
      } else if (op === OP_DEL) {
        const pathLen = v.getUint16(at + 2, true);
        const parentMtime = v.getFloat64(at + 8, true);
        const path = utf8Decoder.decode(buf.subarray(at + 16, at + 16 + pathLen));
        this.applyDel(path, (flags & FLAG_HAS_PARENT_MTIME) !== 0 ? parentMtime : -1);
        at += align8(16 + pathLen);
      } else if (op === OP_RENAME) {
        const srcLen = v.getUint16(at + 2, true);
        const dstLen = v.getUint32(at + 4, true);
        const srcParentMtime = v.getFloat64(at + 8, true);
        const dstParentMtime = v.getFloat64(at + 16, true);
        const src = utf8Decoder.decode(buf.subarray(at + 24, at + 24 + srcLen));
        const dst = utf8Decoder.decode(buf.subarray(at + 24 + srcLen, at + 24 + srcLen + dstLen));
        this.applyRename(src, dst, srcParentMtime, dstParentMtime);
        at += align8(24 + srcLen + dstLen);
      } else if (op === OP_SET_META) {
        const pathLen = v.getUint16(at + 2, true);
        const mode = v.getInt32(at + 4, true);
        const ino = v.getInt32(at + 8, true);
        const size = v.getFloat64(at + 16, true);
        const mtime = v.getFloat64(at + 24, true);
        const atime = v.getFloat64(at + 32, true);
        const ctime = v.getFloat64(at + 40, true);
        const birthtime = v.getFloat64(at + 48, true);
        const path = utf8Decoder.decode(buf.subarray(at + 56, at + 56 + pathLen));
        this.applySetMeta(path, mode, ino, size, mtime, atime, ctime, birthtime);
        at += align8(56 + pathLen);
      } else {
        throw new Error(`ShmVfsMirrorClient: unknown journal op ${op}`);
      }
    }
  }

  private ensureParentDir(normalized: string): { parent: MirrorDirNode; name: string } {
    let dir = this.root;
    let start = 1;
    const len = normalized.length;
    for (;;) {
      const slash = normalized.indexOf('/', start);
      if (slash === -1) return { parent: dir, name: normalized.slice(start) };
      const seg = normalized.slice(start, slash);
      let next = dir.children.get(seg);
      if (!next || next.kind !== 'dir') {
        next = makeMirrorDir();
        dir.children.set(seg, next);
        dir.sortedDirents = null;
      }
      dir = next;
      start = slash + 1;
      if (start >= len) return { parent: dir, name: '' };
    }
  }

  private getParentDir(normalized: string): { parent: MirrorDirNode; name: string } | null {
    if (normalized === '/') return null;
    let dir = this.root;
    let start = 1;
    for (;;) {
      const slash = normalized.indexOf('/', start);
      if (slash === -1) return { parent: dir, name: normalized.slice(start) };
      const seg = normalized.slice(start, slash);
      const next = dir.children.get(seg);
      if (!next || next.kind !== 'dir') return null;
      dir = next;
      start = slash + 1;
    }
  }

  private putFile(
    path: string,
    mode: number,
    ino: number,
    size: number,
    mtime: number,
    atime: number,
    ctime: number,
    birthtime: number,
    contentOffset: number,
    contentLen: number,
    parentMtime: number,
    readonly: boolean,
  ): void {
    const { parent, name } = this.ensureParentDir(path);
    parent.children.set(name, {
      kind: 'file',
      mode,
      ino,
      size,
      mtime,
      atime,
      ctime,
      birthtime,
      readonly,
      contentOffset,
      contentLen,
      cachedBytes: null,
    });
    parent.sortedDirents = null;
    if (parentMtime >= 0) parent.mtime = parentMtime;
  }

  private putDir(
    path: string,
    mode: number,
    ino: number,
    mtime: number,
    atime: number,
    ctime: number,
    birthtime: number,
    parentMtime: number,
    readonly: boolean,
  ): void {
    if (path === '/') {
      this.root.mode = mode;
      this.root.ino = ino;
      this.root.mtime = mtime;
      this.root.atime = atime;
      this.root.ctime = ctime;
      this.root.birthtime = birthtime;
      return;
    }
    const { parent, name } = this.ensureParentDir(path);
    const existing = parent.children.get(name);
    if (existing && existing.kind === 'dir') {
      existing.mode = mode;
      existing.ino = ino;
      existing.mtime = mtime;
      existing.atime = atime;
      existing.ctime = ctime;
      existing.birthtime = birthtime;
      if (!readonly) existing.readonly = false;
    } else {
      parent.children.set(name, makeMirrorDir(mode, ino, mtime, atime, ctime, birthtime, readonly));
      parent.sortedDirents = null;
    }
    if (parentMtime >= 0) parent.mtime = parentMtime;
  }

  private putLink(
    path: string,
    target: string,
    mode: number,
    ino: number,
    size: number,
    mtime: number,
    atime: number,
    ctime: number,
    birthtime: number,
    parentMtime: number,
    readonly: boolean,
  ): void {
    const { parent, name } = this.ensureParentDir(path);
    parent.children.set(name, {
      kind: 'link',
      target,
      mode,
      ino,
      size,
      mtime,
      atime,
      ctime,
      birthtime,
      readonly,
    });
    parent.sortedDirents = null;
    if (parentMtime >= 0) parent.mtime = parentMtime;
  }

  private applyDel(path: string, parentMtime: number): void {
    if (path === '/') {
      this.root.children.clear();
      this.root.sortedDirents = null;
      return;
    }
    const found = this.getParentDir(path);
    if (!found) return;
    found.parent.children.delete(found.name);
    found.parent.sortedDirents = null;
    if (parentMtime >= 0) found.parent.mtime = parentMtime;
  }

  private applyRename(
    src: string,
    dst: string,
    srcParentMtime: number,
    dstParentMtime: number,
  ): void {
    const srcFound = this.getParentDir(src);
    if (!srcFound) return;
    const node = srcFound.parent.children.get(srcFound.name);
    if (!node) return;
    srcFound.parent.children.delete(srcFound.name);
    srcFound.parent.sortedDirents = null;
    srcFound.parent.mtime = srcParentMtime;
    const dstFound = this.ensureParentDir(dst);
    dstFound.parent.children.set(dstFound.name, node);
    dstFound.parent.sortedDirents = null;
    dstFound.parent.mtime = dstParentMtime;
  }

  private applySetMeta(
    path: string,
    mode: number,
    ino: number,
    size: number,
    mtime: number,
    atime: number,
    ctime: number,
    birthtime: number,
  ): void {
    let node: MirrorNode | undefined;
    if (path === '/') {
      node = this.root;
    } else {
      const found = this.getParentDir(path);
      node = found?.parent.children.get(found.name);
    }
    if (!node) return;
    node.mode = mode;
    node.ino = ino;
    node.mtime = mtime;
    node.atime = atime;
    node.ctime = ctime;
    node.birthtime = birthtime;
    if (node.kind === 'file' || node.kind === 'link') node.size = size;
  }

  private resolveLenient(normalized: string): MirrorNode | null {
    if (normalized === '/') return this.root;
    let node: MirrorNode = this.root;
    let start = 1;
    const len = normalized.length;
    while (start < len) {
      if (node.kind === 'link') throw linkAt(normalized.slice(0, start - 1));
      if (node.kind !== 'dir') return null;
      const slash = normalized.indexOf('/', start);
      const seg = slash === -1 ? normalized.slice(start) : normalized.slice(start, slash);
      const next = node.children.get(seg);
      if (!next) return null;
      node = next;
      if (slash === -1) break;
      start = slash + 1;
    }
    return node;
  }

  private resolveStrict(normalized: string, reportPath: string): MirrorNode | null {
    if (normalized === '/') return this.root;
    let node: MirrorNode = this.root;
    let start = 1;
    const len = normalized.length;
    while (start < len) {
      if (node.kind === 'link') throw linkAt(normalized.slice(0, start - 1));
      if (node.kind !== 'dir') throw new VfsError('ENOTDIR', reportPath);
      const slash = normalized.indexOf('/', start);
      const seg = slash === -1 ? normalized.slice(start) : normalized.slice(start, slash);
      const next = node.children.get(seg);
      if (!next) return null;
      node = next;
      if (slash === -1) break;
      start = slash + 1;
    }
    return node;
  }

  private followed(normalized: string, reportPath: string): MirrorFileNode | MirrorDirNode | null {
    const node = this.resolveStrict(normalized, reportPath);
    if (node?.kind === 'link') throw linkAt(normalized);
    return node;
  }

  existsSync(path: string): boolean | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.resolveLenient(normalized);
    if (node?.kind === 'link') throw linkAt(normalized);
    return node !== null;
  }

  statSync(path: string): FsStat | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.followed(normalized, path);
    if (!node) throw new VfsError('ENOENT', path);
    return mirrorStatOf(node);
  }

  statSyncOrNull(path: string): FsStat | null | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.resolveLenient(normalized);
    if (node?.kind === 'link') throw linkAt(normalized);
    return node === null ? null : mirrorStatOf(node);
  }

  lstatSync(path: string): FsStat | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.resolveStrict(normalized, path);
    if (!node) throw new VfsError('ENOENT', path);
    return mirrorStatOf(node);
  }

  readdirSync(path: string): readonly VfsDirent[] | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.followed(normalized, path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    if (node.sortedDirents !== null) return node.sortedDirents;
    const out: VfsDirent[] = [];
    for (const [name, child] of node.children) {
      out.push({
        name,
        isFile: child.kind === 'file',
        isDirectory: child.kind === 'dir',
        isSymbolicLink: child.kind === 'link',
      });
    }
    out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    node.sortedDirents = ObjectCtor.freeze(out);
    return node.sortedDirents;
  }

  readlinkSync(path: string): string | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.resolveStrict(normalized, path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'link') throw new VfsError('EINVAL', path);
    return node.target;
  }

  realpathSync(path: string): string | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    if (!this.followed(normalized, path)) throw new VfsError('ENOENT', path);
    return normalized;
  }

  readFileBytesSync(path: string): Uint8Array | null | undefined {
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.followed(normalized, path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'file') throw new VfsError('EISDIR', path);
    if (node.size === 0) return new Uint8ArrayCtor(0);
    if (node.contentOffset >= 0) {
      const cgen1 = atomicLoad(this.ctrl, IDX_CONTENT_GEN);
      if (
        (cgen1 & 1) === 0 &&
        node.contentOffset + node.contentLen <= this.contentBytes.byteLength
      ) {
        const out = new Uint8ArrayCtor(node.contentLen);
        out.set(
          this.contentBytes.subarray(node.contentOffset, node.contentOffset + node.contentLen),
        );
        if (atomicLoad(this.ctrl, IDX_CONTENT_GEN) === cgen1) return out;
      }
    }
    if (node.cachedBytes !== null) return new Uint8ArrayCtor(node.cachedBytes);
    return null;
  }

  readFileRangeSync(path: string, position: number, length: number): Uint8Array | null | undefined {
    assertReadRange(position, length);
    if (!this.sync()) return undefined;
    const normalized = normalizeAbsolute(path);
    const node = this.followed(normalized, path);
    if (!node) throw new VfsError('ENOENT', path);
    if (node.kind !== 'file') throw new VfsError('EISDIR', path);
    const size = node.size;
    const start = Math.min(position, size);
    const count = Math.min(size, start + length) - start;
    if (count <= 0) return new Uint8ArrayCtor(0);
    if (node.contentOffset >= 0) {
      const cgen1 = atomicLoad(this.ctrl, IDX_CONTENT_GEN);
      if ((cgen1 & 1) === 0 && node.contentOffset + start + count <= this.contentBytes.byteLength) {
        const out = new Uint8ArrayCtor(count);
        out.set(
          this.contentBytes.subarray(
            node.contentOffset + start,
            node.contentOffset + start + count,
          ),
        );
        if (atomicLoad(this.ctrl, IDX_CONTENT_GEN) === cgen1) return out;
      }
    }
    if (node.cachedBytes !== null) {
      const out = new Uint8ArrayCtor(count);
      out.set(node.cachedBytes.subarray(start, start + count));
      return out;
    }
    return null;
  }

  /** Current committed mutation sequence number, used to guard read-through caching against concurrent writes. */
  currentSeq(): number {
    return atomicLoad(this.ctrl, IDX_SEQ);
  }

  cacheReadThrough(path: string, bytes: Uint8Array, seqBefore: number): void {
    if (atomicLoad(this.ctrl, IDX_SEQ) !== seqBefore) return;
    if (!this.sync()) return;
    if (atomicLoad(this.ctrl, IDX_SEQ) !== seqBefore) return;
    const normalized = normalizeAbsolute(path);
    const node = this.resolveLenient(normalized);
    if (node?.kind === 'file' && node.size === bytes.byteLength && node.contentOffset < 0) {
      node.cachedBytes = new Uint8ArrayCtor(bytes);
    }
  }
}
