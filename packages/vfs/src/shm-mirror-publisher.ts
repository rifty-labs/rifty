/**
 * Owner-side FsSync wrapper that records every mutation to the underlying store
 * (and any mounted read-only overlays like `npmMount`) into `SharedVfsBuffers`
 * synchronously BEFORE the mutation returns.
 */
import type { FsSync } from './fs-sync.ts';
import type { FlushOptions, PersistFailureReport } from './opfs-sync-types.ts';
import { dirnameNormalized, normalizeAbsolute } from './path.ts';
import {
  DEFAULT_SHM_CONTENT_BYTES,
  DEFAULT_SHM_META_BYTES,
  FLAG_HAS_PARENT_MTIME,
  FLAG_READONLY,
  HEADER_BYTES,
  IDX_ACTIVE,
  IDX_CONTENT_GEN,
  IDX_CONTENT_HEAD,
  IDX_META_GEN,
  IDX_META_HEAD,
  IDX_SEQ,
  MAX_LAZY_PUBLISH_BYTES,
  MAX_RANGE_PUBLISH_BYTES,
  OP_DEL,
  OP_PUT_DIR,
  OP_PUT_FILE,
  OP_PUT_LINK,
  OP_RENAME,
  OP_SET_META,
  type SharedVfsBuffers,
  type ShmVfsPublisherOptions,
  align8,
  lstatOrNullStore,
} from './shm-mirror-layout.ts';
import { DEFAULT_DIR_MODE, type FsStat, LINK_MODE } from './stat-metadata.ts';
import type { VfsDirent } from './types.ts';

const {
  Uint8Array: Uint8ArrayCtor,
  Int32Array: Int32ArrayCtor,
  DataView: DataViewCtor,
  Map: MapCtor,
  Set: SetCtor,
  SharedArrayBuffer: SharedArrayBufferCtor,
  Object: ObjectCtor,
} = globalThis;
const atomicLoad = Atomics.load.bind(Atomics);
const atomicStore = Atomics.store.bind(Atomics);
const atomicNotify = Atomics.notify.bind(Atomics);
const utf8Encoder = new TextEncoder();

interface OverlaySource {
  readonly fs: FsSync;
  readonly root: string;
}

interface ContentSlot {
  readonly offset: number;
  readonly len: number;
  readonly size: number;
}

interface OptionalStoreMethods {
  flush?: (options?: FlushOptions) => Promise<PersistFailureReport | undefined>;
  fence?: () => Promise<void>;
}

export class ShmVfsPublisher implements FsSync {
  readonly buffers: SharedVfsBuffers;
  private readonly ctrl: Int32Array;
  private readonly metaBytes: Uint8Array;
  private readonly metaView: DataView;
  private readonly contentBytes: Uint8Array;
  private metaHead = HEADER_BYTES;
  private contentHead = 0;
  private seq = 0;
  private active = true;
  private compacting = false;
  /** Tracks live dirs so idempotent `mkdir({ recursive: true })` emits zero journal noise. */
  private readonly trackedDirs = new SetCtor<string>();
  /** Tracks immutable content slab locations for CoW `copyFileSync` and compaction. */
  private readonly contentIndex = new MapCtor<string, ContentSlot>();
  /** Tracks last-known file sizes so single-chunk `writeFileRangeSync` publishes directly. */
  private readonly fileSizes = new MapCtor<string, number>();
  /** Mounted read-only overlays (e.g. `npmMount`) re-emitted if compaction runs. */
  private readonly overlays: OverlaySource[] = [];

  readonly flush?: (options?: FlushOptions) => Promise<PersistFailureReport | undefined>;
  readonly fence?: () => Promise<void>;

  constructor(
    private readonly inner: FsSync & OptionalStoreMethods,
    options: ShmVfsPublisherOptions = {},
  ) {
    const metaSize = Math.max(
      HEADER_BYTES + 1024,
      align8(options.metaBytes ?? DEFAULT_SHM_META_BYTES),
    );
    const contentSize = Math.max(1024, options.contentBytes ?? DEFAULT_SHM_CONTENT_BYTES);
    const meta = new SharedArrayBufferCtor(metaSize);
    const content = new SharedArrayBufferCtor(contentSize);
    this.buffers = ObjectCtor.freeze({ meta, content });
    this.ctrl = new Int32ArrayCtor(meta, 0, HEADER_BYTES >> 2);
    this.metaBytes = new Uint8ArrayCtor(meta);
    this.metaView = new DataViewCtor(meta);
    this.contentBytes = new Uint8ArrayCtor(content);

    if (typeof inner.flush === 'function') {
      this.flush = (opts) => (inner.flush as NonNullable<OptionalStoreMethods['flush']>)(opts);
    }
    if (typeof inner.fence === 'function') {
      this.fence = () => (inner.fence as NonNullable<OptionalStoreMethods['fence']>)();
    }

    this.seedFromStore('/');
    atomicStore(this.ctrl, IDX_META_HEAD, this.metaHead);
    atomicStore(this.ctrl, IDX_CONTENT_HEAD, this.contentHead);
    atomicStore(this.ctrl, IDX_SEQ, ++this.seq);
    atomicStore(this.ctrl, IDX_ACTIVE, this.active ? 1 : 0);
  }

  /** Publish a read-only overlay (e.g. `npmMount` image) into the shared mirror. */
  publishOverlay(image: FsSync, root = '/'): void {
    const normalizedRoot = normalizeAbsolute(root);
    this.overlays.push({ fs: image, root: normalizedRoot });
    if (!this.active) return;
    this.walkOverlay(image, normalizedRoot, true);
    this.commitMeta();
  }

  private walkOverlay(image: FsSync, path: string, checkExistingDir: boolean): void {
    const stat = lstatOrNullStore(image, path);
    if (stat === null) return;
    if (stat.isDirectory) {
      if (!checkExistingDir || !this.trackedDirs.has(path)) {
        this.appendPutDir(path, stat, 0, false, true);
      }
      for (const entry of image.readdirSync(path)) {
        const child = path === '/' ? `/${entry.name}` : `${path}/${entry.name}`;
        this.walkOverlay(image, child, checkExistingDir);
      }
      return;
    }
    if (stat.isSymbolicLink) {
      this.appendPutLink(path, image.readlinkSync(path), stat, 0, false, true);
      return;
    }
    const size = stat.size ?? 0;
    const existingSlot = this.contentIndex.get(path);
    let slot: ContentSlot | null = null;
    if (existingSlot && existingSlot.size === size) {
      slot = existingSlot;
    } else if (size > 0) {
      slot = this.storeContent(path, image.readFileBytesSync(path));
    }
    this.fileSizes.set(path, size);
    this.appendPutFile(path, stat, slot?.offset ?? -1, slot?.len ?? 0, 0, false, true);
  }

  private seedFromStore(root: string): void {
    const stat = lstatOrNullStore(this.inner, root);
    if (stat === null) return;
    if (stat.isDirectory) {
      this.trackedDirs.add(root);
      this.appendPutDir(root, stat, 0, false, false);
      for (const entry of this.inner.readdirSync(root)) {
        const child = root === '/' ? `/${entry.name}` : `${root}/${entry.name}`;
        this.seedFromStore(child);
      }
      return;
    }
    if (stat.isSymbolicLink) {
      this.appendPutLink(root, this.inner.readlinkSync(root), stat, 0, false, false);
      return;
    }
    const existingSlot = this.contentIndex.get(root);
    const size = stat.size ?? 0;
    let slot: ContentSlot | null = null;
    if (existingSlot && existingSlot.size === size) {
      slot = existingSlot;
    } else if (size > 0) {
      slot = this.storeContent(root, this.inner.readFileBytesSync(root));
    }
    this.fileSizes.set(root, size);
    this.appendPutFile(root, stat, slot?.offset ?? -1, slot?.len ?? 0, 0, false, false);
  }

  private storeContent(path: string, bytes: Uint8Array): ContentSlot | null {
    const len = bytes.byteLength;
    if (len === 0) {
      const slot: ContentSlot = { offset: 0, len: 0, size: 0 };
      this.contentIndex.set(path, slot);
      return slot;
    }
    if (this.contentHead + len > this.contentBytes.byteLength) {
      this.contentIndex.delete(path);
      return null;
    }
    const offset = this.contentHead;
    this.contentBytes.set(bytes, offset);
    this.contentHead = offset + len;
    atomicStore(this.ctrl, IDX_CONTENT_HEAD, this.contentHead);
    const slot: ContentSlot = { offset, len, size: len };
    this.contentIndex.set(path, slot);
    return slot;
  }

  private ensureMetaSpace(recordBytes: number): boolean {
    if (!this.active) return false;
    if (this.metaHead + recordBytes <= this.metaBytes.byteLength) return true;
    if (this.compacting) {
      this.active = false;
      atomicStore(this.ctrl, IDX_ACTIVE, 0);
      return false;
    }
    this.compact();
    if (!this.active || this.metaHead + recordBytes > this.metaBytes.byteLength) {
      this.active = false;
      atomicStore(this.ctrl, IDX_ACTIVE, 0);
      return false;
    }
    return true;
  }

  private compact(): void {
    this.compacting = true;
    const gen = atomicLoad(this.ctrl, IDX_META_GEN);
    atomicStore(this.ctrl, IDX_META_GEN, gen + 1);
    this.metaHead = HEADER_BYTES;
    this.trackedDirs.clear();

    const reclaimContent = this.contentHead > (this.contentBytes.byteLength * 4) / 5;
    let cgen = 0;
    if (reclaimContent) {
      cgen = atomicLoad(this.ctrl, IDX_CONTENT_GEN);
      atomicStore(this.ctrl, IDX_CONTENT_GEN, cgen + 1);
      this.contentHead = 0;
      this.contentIndex.clear();
    }

    try {
      this.fileSizes.clear();
      this.seedFromStore('/');
      for (const overlay of this.overlays) {
        this.walkOverlay(overlay.fs, overlay.root, true);
      }
    } finally {
      if (reclaimContent) {
        atomicStore(this.ctrl, IDX_CONTENT_HEAD, this.contentHead);
        atomicStore(this.ctrl, IDX_CONTENT_GEN, cgen + 2);
      }
      atomicStore(this.ctrl, IDX_META_HEAD, this.metaHead);
      atomicStore(this.ctrl, IDX_SEQ, ++this.seq);
      atomicStore(this.ctrl, IDX_META_GEN, gen + 2);
      atomicNotify(this.ctrl, IDX_META_GEN);
      this.compacting = false;
    }
  }

  private commitMeta(): void {
    if (!this.active) return;
    atomicStore(this.ctrl, IDX_META_HEAD, this.metaHead);
    atomicStore(this.ctrl, IDX_SEQ, ++this.seq);
  }

  private parentMtimeOf(normalized: string): { has: boolean; mtime: number } {
    if (normalized === '/') return { has: false, mtime: 0 };
    const pstat = lstatOrNullStore(this.inner, dirnameNormalized(normalized));
    return pstat ? { has: true, mtime: pstat.mtime ?? 0 } : { has: false, mtime: 0 };
  }

  private appendPutFile(
    path: string,
    stat: FsStat,
    contentOffset: number,
    contentLen: number,
    parentMtime: number,
    hasParentMtime: boolean,
    readonly: boolean,
  ): void {
    const pathBuf = utf8Encoder.encode(path);
    const total = align8(72 + pathBuf.byteLength);
    if (!this.ensureMetaSpace(total)) return;
    const at = this.metaHead;
    const v = this.metaView;
    const flags = (readonly ? FLAG_READONLY : 0) | (hasParentMtime ? FLAG_HAS_PARENT_MTIME : 0);
    v.setUint8(at, OP_PUT_FILE);
    v.setUint8(at + 1, flags);
    v.setUint16(at + 2, pathBuf.byteLength, true);
    v.setInt32(at + 4, stat.mode ?? 0o644, true);
    v.setInt32(at + 8, stat.metadata?.ino ?? 0, true);
    v.setInt32(at + 12, contentOffset, true);
    v.setInt32(at + 16, contentLen, true);
    v.setInt32(at + 20, 0, true);
    v.setFloat64(at + 24, stat.size ?? 0, true);
    v.setFloat64(at + 32, stat.mtime ?? 0, true);
    v.setFloat64(at + 40, stat.atime ?? 0, true);
    v.setFloat64(at + 48, stat.metadata?.ctime ?? 0, true);
    v.setFloat64(at + 56, stat.metadata?.birthtime ?? 0, true);
    v.setFloat64(at + 64, parentMtime, true);
    this.metaBytes.set(pathBuf, at + 72);
    this.metaHead = at + total;
  }

  private appendPutDir(
    path: string,
    stat: FsStat,
    parentMtime: number,
    hasParentMtime: boolean,
    readonly: boolean,
  ): void {
    const pathBuf = utf8Encoder.encode(path);
    const total = align8(56 + pathBuf.byteLength);
    if (!this.ensureMetaSpace(total)) return;
    const at = this.metaHead;
    const v = this.metaView;
    const flags = (readonly ? FLAG_READONLY : 0) | (hasParentMtime ? FLAG_HAS_PARENT_MTIME : 0);
    v.setUint8(at, OP_PUT_DIR);
    v.setUint8(at + 1, flags);
    v.setUint16(at + 2, pathBuf.byteLength, true);
    v.setInt32(at + 4, stat.mode ?? DEFAULT_DIR_MODE, true);
    v.setInt32(at + 8, stat.metadata?.ino ?? 0, true);
    v.setInt32(at + 12, 0, true);
    v.setFloat64(at + 16, stat.mtime ?? 0, true);
    v.setFloat64(at + 24, stat.atime ?? 0, true);
    v.setFloat64(at + 32, stat.metadata?.ctime ?? 0, true);
    v.setFloat64(at + 40, stat.metadata?.birthtime ?? 0, true);
    v.setFloat64(at + 48, parentMtime, true);
    this.metaBytes.set(pathBuf, at + 56);
    this.metaHead = at + total;
  }

  private appendPutLink(
    path: string,
    target: string,
    stat: FsStat,
    parentMtime: number,
    hasParentMtime: boolean,
    readonly: boolean,
  ): void {
    const pathBuf = utf8Encoder.encode(path);
    const targetBuf = utf8Encoder.encode(target);
    const total = align8(64 + pathBuf.byteLength + targetBuf.byteLength);
    if (!this.ensureMetaSpace(total)) return;
    const at = this.metaHead;
    const v = this.metaView;
    const flags = (readonly ? FLAG_READONLY : 0) | (hasParentMtime ? FLAG_HAS_PARENT_MTIME : 0);
    v.setUint8(at, OP_PUT_LINK);
    v.setUint8(at + 1, flags);
    v.setUint16(at + 2, pathBuf.byteLength, true);
    v.setUint32(at + 4, targetBuf.byteLength, true);
    v.setInt32(at + 8, stat.mode ?? LINK_MODE, true);
    v.setInt32(at + 12, stat.metadata?.ino ?? 0, true);
    v.setFloat64(at + 16, stat.size ?? targetBuf.byteLength, true);
    v.setFloat64(at + 24, stat.mtime ?? 0, true);
    v.setFloat64(at + 32, stat.atime ?? 0, true);
    v.setFloat64(at + 40, stat.metadata?.ctime ?? 0, true);
    v.setFloat64(at + 48, stat.metadata?.birthtime ?? 0, true);
    v.setFloat64(at + 56, parentMtime, true);
    this.metaBytes.set(pathBuf, at + 64);
    this.metaBytes.set(targetBuf, at + 64 + pathBuf.byteLength);
    this.metaHead = at + total;
  }

  private appendDel(path: string, parentMtime: number, hasParentMtime: boolean): void {
    const pathBuf = utf8Encoder.encode(path);
    const total = align8(16 + pathBuf.byteLength);
    if (!this.ensureMetaSpace(total)) return;
    const at = this.metaHead;
    const v = this.metaView;
    v.setUint8(at, OP_DEL);
    v.setUint8(at + 1, hasParentMtime ? FLAG_HAS_PARENT_MTIME : 0);
    v.setUint16(at + 2, pathBuf.byteLength, true);
    v.setInt32(at + 4, 0, true);
    v.setFloat64(at + 8, parentMtime, true);
    this.metaBytes.set(pathBuf, at + 16);
    this.metaHead = at + total;
  }

  private appendRename(
    src: string,
    dst: string,
    srcParentMtime: number,
    dstParentMtime: number,
  ): void {
    const srcBuf = utf8Encoder.encode(src);
    const dstBuf = utf8Encoder.encode(dst);
    const total = align8(24 + srcBuf.byteLength + dstBuf.byteLength);
    if (!this.ensureMetaSpace(total)) return;
    const at = this.metaHead;
    const v = this.metaView;
    v.setUint8(at, OP_RENAME);
    v.setUint8(at + 1, FLAG_HAS_PARENT_MTIME);
    v.setUint16(at + 2, srcBuf.byteLength, true);
    v.setUint32(at + 4, dstBuf.byteLength, true);
    v.setFloat64(at + 8, srcParentMtime, true);
    v.setFloat64(at + 16, dstParentMtime, true);
    this.metaBytes.set(srcBuf, at + 24);
    this.metaBytes.set(dstBuf, at + 24 + srcBuf.byteLength);
    this.metaHead = at + total;
  }

  private appendSetMeta(path: string, stat: FsStat): void {
    const pathBuf = utf8Encoder.encode(path);
    const total = align8(56 + pathBuf.byteLength);
    if (!this.ensureMetaSpace(total)) return;
    const at = this.metaHead;
    const v = this.metaView;
    v.setUint8(at, OP_SET_META);
    v.setUint8(at + 1, 0);
    v.setUint16(at + 2, pathBuf.byteLength, true);
    v.setInt32(at + 4, stat.mode ?? 0o644, true);
    v.setInt32(at + 8, stat.metadata?.ino ?? 0, true);
    v.setInt32(at + 12, 0, true);
    v.setFloat64(at + 16, stat.size ?? 0, true);
    v.setFloat64(at + 24, stat.mtime ?? 0, true);
    v.setFloat64(at + 32, stat.atime ?? 0, true);
    v.setFloat64(at + 40, stat.metadata?.ctime ?? 0, true);
    v.setFloat64(at + 48, stat.metadata?.birthtime ?? 0, true);
    this.metaBytes.set(pathBuf, at + 56);
    this.metaHead = at + total;
  }

  private dropSubtreeTracking(prefix: string): void {
    if (prefix === '/') {
      this.trackedDirs.clear();
      this.trackedDirs.add('/');
      this.contentIndex.clear();
      this.fileSizes.clear();
      return;
    }
    const childPrefix = `${prefix}/`;
    if (this.trackedDirs.delete(prefix)) {
      for (const dir of this.trackedDirs) {
        if (dir.startsWith(childPrefix)) this.trackedDirs.delete(dir);
      }
      for (const key of this.contentIndex.keys()) {
        if (key.startsWith(childPrefix)) this.contentIndex.delete(key);
      }
      for (const key of this.fileSizes.keys()) {
        if (key.startsWith(childPrefix)) this.fileSizes.delete(key);
      }
    }
    this.contentIndex.delete(prefix);
    this.fileSizes.delete(prefix);
  }

  private renameTracking(src: string, dst: string): void {
    const srcPrefix = `${src}/`;
    const dstPrefix = `${dst}/`;
    const movedDirs: string[] = [];
    for (const dir of this.trackedDirs) {
      if (dir === src || dir.startsWith(srcPrefix)) movedDirs.push(dir);
    }
    for (const dir of movedDirs) this.trackedDirs.delete(dir);
    for (const dir of movedDirs) {
      this.trackedDirs.add(dir === src ? dst : dstPrefix + dir.slice(srcPrefix.length));
    }

    const movedContent: [string, ContentSlot][] = [];
    for (const [key, slot] of this.contentIndex) {
      if (key === src || key.startsWith(srcPrefix)) movedContent.push([key, slot]);
    }
    for (const [key] of movedContent) this.contentIndex.delete(key);
    for (const [key, slot] of movedContent) {
      this.contentIndex.set(key === src ? dst : dstPrefix + key.slice(srcPrefix.length), slot);
    }

    const movedSizes: [string, number][] = [];
    for (const [key, size] of this.fileSizes) {
      if (key === src || key.startsWith(srcPrefix)) movedSizes.push([key, size]);
    }
    for (const [key] of movedSizes) this.fileSizes.delete(key);
    for (const [key, size] of movedSizes) {
      this.fileSizes.set(key === src ? dst : dstPrefix + key.slice(srcPrefix.length), size);
    }
  }

  existsSync(path: string): boolean {
    return this.inner.existsSync(path);
  }
  readFileBytesSync(path: string): Uint8Array {
    const bytes = this.inner.readFileBytesSync(path);
    // Lazy publish-on-read: a file written in multiple chunks (>256 KiB, e.g. pnpm.mjs / worker.js)
    // had contentOffset=-1 during writes; publishing it on first RPC read lets all continuation chunks,
    // sibling worker_threads, and subsequent commands read it from contentSab in 0 RPCs.
    if (this.active && bytes.byteLength > 0 && bytes.byteLength <= MAX_LAZY_PUBLISH_BYTES) {
      const normalized = normalizeAbsolute(path);
      const existing = this.contentIndex.get(normalized);
      if (!existing || existing.size !== bytes.byteLength) {
        const stat = lstatOrNullStore(this.inner, normalized);
        if (stat?.isFile) {
          const slot = this.storeContent(normalized, bytes);
          if (slot) {
            this.fileSizes.set(normalized, stat.size ?? bytes.byteLength);
            this.appendPutFile(normalized, stat, slot.offset, slot.len, 0, false, false);
            this.commitMeta();
          }
        }
      }
    }
    return bytes;
  }
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return this.inner.readFileRangeSync(path, position, length);
  }
  readdirSync(path: string): readonly VfsDirent[] {
    return this.inner.readdirSync(path);
  }
  statSync(path: string): FsStat {
    return this.inner.statSync(path);
  }
  statSyncOrNull(path: string): FsStat | null {
    return this.inner.statSyncOrNull(path);
  }
  lstatSync(path: string): FsStat {
    return this.inner.lstatSync(path);
  }
  readlinkSync(path: string): string {
    return this.inner.readlinkSync(path);
  }
  realpathSync(path: string): string {
    return this.inner.realpathSync(path);
  }
  syncFile(path: string): Promise<void> | undefined {
    return this.inner.syncFile(path);
  }

  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.inner.writeFileSync(path, data, mode);
    if (!this.active) return;
    const normalized = normalizeAbsolute(path);
    const stat = this.inner.lstatSync(normalized);
    const pm = this.parentMtimeOf(normalized);
    const slot = this.storeContent(normalized, data);
    this.fileSizes.set(normalized, stat.size ?? data.byteLength);
    this.appendPutFile(
      normalized,
      stat,
      slot?.offset ?? -1,
      slot?.len ?? 0,
      pm.mtime,
      pm.has,
      false,
    );
    this.commitMeta();
  }

  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    const normalized = normalizeAbsolute(path);
    const prevSize = this.fileSizes.get(normalized);
    const end = this.inner.writeFileRangeSync(path, data, position);
    if (!this.active) return end;
    const stat = this.inner.lstatSync(normalized);
    const newSize = stat.size ?? end;
    this.fileSizes.set(normalized, newSize);
    if (
      prevSize === 0 &&
      (position === 0 || position === null) &&
      data.byteLength === newSize &&
      data.byteLength <= MAX_RANGE_PUBLISH_BYTES
    ) {
      const slot = this.storeContent(normalized, data);
      this.appendPutFile(normalized, stat, slot?.offset ?? -1, slot?.len ?? 0, 0, false, false);
    } else {
      this.contentIndex.delete(normalized);
      this.appendPutFile(normalized, stat, -1, 0, 0, false, false);
    }
    this.commitMeta();
    return end;
  }

  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    const normalized = normalizeAbsolute(path);
    const missing: string[] = [];
    if (this.active && !this.trackedDirs.has(normalized)) {
      let cur = normalized;
      while (cur !== '/' && !this.trackedDirs.has(cur)) {
        missing.push(cur);
        cur = dirnameNormalized(cur);
      }
      missing.reverse();
    }
    this.inner.mkdirSync(path, options);
    if (!this.active || missing.length === 0) return;
    for (const dir of missing) {
      this.trackedDirs.add(dir);
      const stat = this.inner.lstatSync(dir);
      const pm = this.parentMtimeOf(dir);
      this.appendPutDir(dir, stat, pm.mtime, pm.has, false);
    }
    this.commitMeta();
  }

  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.inner.rmSync(path, options);
    if (!this.active) return;
    const normalized = normalizeAbsolute(path);
    if (normalized === '/') {
      this.dropSubtreeTracking('/');
      this.appendDel('/', 0, false);
      this.commitMeta();
      return;
    }
    if (lstatOrNullStore(this.inner, normalized) !== null) return;
    this.dropSubtreeTracking(normalized);
    const pm = this.parentMtimeOf(normalized);
    this.appendDel(normalized, pm.mtime, pm.has);
    this.commitMeta();
  }

  renameSync(src: string, dst: string): void {
    this.inner.renameSync(src, dst);
    if (!this.active) return;
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    if (s === d) return;
    this.dropSubtreeTracking(d);
    this.renameTracking(s, d);
    const spm = this.parentMtimeOf(s);
    const dpm = this.parentMtimeOf(d);
    this.appendRename(s, d, spm.mtime, dpm.mtime);
    this.commitMeta();
  }

  copyFileSync(src: string, dst: string): void {
    this.inner.copyFileSync(src, dst);
    if (!this.active) return;
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    const stat = this.inner.lstatSync(d);
    const pm = this.parentMtimeOf(d);
    const size = stat.size ?? 0;
    let slot: ContentSlot | null = null;
    const srcSlot = this.contentIndex.get(s);
    if (srcSlot && srcSlot.size === size) {
      slot = srcSlot;
      this.contentIndex.set(d, srcSlot);
    } else if (size === 0) {
      slot = { offset: 0, len: 0, size: 0 };
      this.contentIndex.set(d, slot);
    } else {
      slot = this.storeContent(d, this.inner.readFileBytesSync(d));
      if (slot) this.contentIndex.set(s, slot);
    }
    this.fileSizes.set(d, size);
    this.appendPutFile(d, stat, slot?.offset ?? -1, slot?.len ?? 0, pm.mtime, pm.has, false);
    this.commitMeta();
  }

  cpSync(src: string, dst: string, options?: { recursive?: boolean }): void {
    this.inner.cpSync(src, dst, options);
    if (!this.active) return;
    this.seedFromStore(normalizeAbsolute(dst));
    this.commitMeta();
  }

  symlinkSync(target: string, path: string): void {
    this.inner.symlinkSync(target, path);
    if (!this.active) return;
    const normalized = normalizeAbsolute(path);
    const stat = this.inner.lstatSync(normalized);
    const pm = this.parentMtimeOf(normalized);
    this.appendPutLink(normalized, target, stat, pm.mtime, pm.has, false);
    this.commitMeta();
  }

  chmodSync(path: string, mode: number): void {
    this.inner.chmodSync(path, mode);
    if (!this.active) return;
    const normalized = normalizeAbsolute(path);
    this.appendSetMeta(normalized, this.inner.lstatSync(normalized));
    this.commitMeta();
  }

  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.inner.utimes(path, atimeMs, mtimeMs);
    if (!this.active) return;
    const normalized = normalizeAbsolute(path);
    this.appendSetMeta(normalized, this.inner.lstatSync(normalized));
    this.commitMeta();
  }

  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.inner.lutimesSync(path, atimeMs, mtimeMs);
    if (!this.active) return;
    const normalized = normalizeAbsolute(path);
    this.appendSetMeta(normalized, this.inner.lstatSync(normalized));
    this.commitMeta();
  }
}
