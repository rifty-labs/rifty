/// <reference lib="webworker" />
/**
 * Worker-only synchronous OPFS mirror (ADR-0013/0072). Content and directory
 * reads use memory preloaded by {@link init}; mutations enqueue OPFS
 * write-through. {@link flush} reports durability before a reload.
 *
 * The warm index (ADR-0014) tracks kind/size/children. Writes through the paired
 * async surface require {@link refreshIndex}; sync mutations update it locally.
 * Sync-access handles open lazily and remain owned by this instance.
 * atime/mtime overrides are memory-only (ADR-0029), lost on reload.
 */

import { NotImplementedError, VfsError, linkAt } from './errors.ts';
import {
  type FsSync,
  type OpenFile,
  type ReplicaRetry,
  assertWriteRange,
  retryReplicaFailures,
  sliceReadRange,
} from './fs-sync.ts';
import { openEntry, unlinkEntry } from './open-file/opfs.ts';
import {
  type DrainTimers,
  OpfsDrainScheduler,
  type PersistOperation,
} from './opfs-drain-scheduler.ts';
import { assertNotCrswapReserved } from './opfs-errors.ts';
import {
  assertMissWalk,
  dirEntry,
  entryImage,
  fileEntry,
  followed,
  imageEntry,
  linkChild,
  linkEntry,
  uncountChild,
  unlinkChild,
} from './opfs-index-entry.ts';
import { PersistLedger } from './opfs-persist-ledger.ts';
import { type IndexEntry, OpfsPreloadError, walkOpfsTree } from './opfs-preload.ts';
import type { ReplicaImage, ReplicaPersistence, ReplicaRecord } from './opfs-replica-types.ts';
import { opfsStat } from './opfs-stat.ts';
import type {
  FlushOptions,
  PairedAsyncSurface,
  PersistFailure,
  PersistFailureReport,
} from './opfs-sync-types.ts';
export type {
  FlushOptions,
  PairedAsyncSurface,
  PersistFailure,
  PersistFailureReport,
  PersistLoss,
} from './opfs-sync-types.ts';
import { type FsStat, PERMISSION_BITS } from './stat-metadata.ts';
export { walkOpfsTree } from './opfs-preload.ts';
import {
  basename,
  basenameNormalized,
  dirname,
  dirnameNormalized,
  normalizeAbsolute,
  segments,
} from './path.ts';
import type { VfsDirent } from './types.ts';
import { VFS_P } from './vfs-nodes.ts';

declare const navigator: { storage?: { getDirectory(): Promise<FileSystemDirectoryHandle> } };

export class OpfsFsSync implements FsSync {
  readonly [retryReplicaFailures]?: ReplicaRetry;
  private readonly handles = new Map<string, FileSystemSyncAccessHandle>();
  private readonly ledger = new PersistLedger();
  private readonly index = new Map<string, IndexEntry>();
  /** atime/mtime side-table — see file header (ADR-0029). */
  private readonly times = new Map<string, { atime: number; mtime: number }>();
  /** The time of a path whose own is not known: never "old" (`find -mtime +7`). */
  private readonly opened = VFS_P.DateNow();

  private readonly root: FileSystemDirectoryHandle;
  private readonly replica: ReplicaPersistence | undefined;
  /**
   * Synchronous file-content cache (ADR-0072). `readFileBytesSync` /
   * `writeFileSync` operate on this map so they never need a mid-call async
   * sync-access-handle open. Seeded at boot from OPFS (see {@link init})
   * and kept authoritative as the page runs; OPFS receives the bytes via
   * async write-through.
   */
  private readonly content = new Map<string, Uint8Array>();
  /** A content view's backing with room (ADR-0576 §2), while the view was never handed out. */
  private readonly roomOf = new WeakMap<Uint8Array, Uint8Array>();
  /**
   * ADR-0358 bounded per-path parallel drain: lane scheduler (same-path
   * order, ancestor gating, structural subtree fences, per-lane watchdog) +
   * its drain-scoped dir-handle cache. The ledger stays HERE (single ledger
   * owner); the scheduler reports timeouts/blocked fences via these hooks.
   */
  private readonly scheduler: OpfsDrainScheduler;
  /**
   * Paired async OPFS surface used for content write-through, content
   * preload, and durable file-bearing structural moves/deletes. `null` when
   * constructed without a pair (the unit-test path), in which case writes
   * stay in-cache only — fine, because those tests never reload a page.
   */
  private readonly asyncSurface: PairedAsyncSurface | null;

  /** Realm-local paired OPFS admission (ADR-0476). */
  static isSupported(): boolean {
    const inWorker =
      typeof globalThis !== 'undefined' &&
      (typeof (globalThis as { importScripts?: unknown }).importScripts !== 'undefined' ||
        (typeof (globalThis as { window?: unknown }).window === 'undefined' &&
          typeof (globalThis as { document?: unknown }).document === 'undefined'));
    if (!inWorker) return false;
    const ctor = (globalThis as { FileSystemFileHandle?: { prototype?: unknown } })
      .FileSystemFileHandle;
    const proto = ctor?.prototype as
      | { createSyncAccessHandle?: unknown; createWritable?: unknown }
      | undefined;
    return (
      typeof proto?.createSyncAccessHandle === 'function' &&
      typeof proto.createWritable === 'function'
    );
  }

  /** Bind a Worker mirror to one captured root and its physical writer. */
  constructor(
    root: FileSystemDirectoryHandle,
    paired?: PairedAsyncSurface,
    options: {
      readonly ioReportTimeoutMs?: number;
      readonly replica?: ReplicaPersistence;
      readonly initialImage?: readonly ReplicaImage[];
      readonly timers?: DrainTimers; // replica drain's; the realm's unless a test supplies a clock
    } = {},
  ) {
    if (!OpfsFsSync.isSupported()) {
      throw new NotImplementedError(
        'OpfsFsSync',
        'sync OPFS only available inside a Web Worker realm',
      );
    }
    this.root = root;
    this.replica = options.replica;
    if (this.replica && !paired) throw new TypeError('Replica requires its paired native surface');
    this.asyncSurface = paired ?? null;
    this.scheduler = new OpfsDrainScheduler(
      {
        bytesOf: (path) => this.content.get(path)?.byteLength ?? 0,
        onTimeout: (operation, error) => this.ledger.recordOperation(operation, error, true),
      },
      options.ioReportTimeoutMs,
      this.replica ? (operations) => this.persistReplicaBatch(operations) : undefined,
      options.timers,
    );
    const replica = this.replica;
    if (replica)
      this[retryReplicaFailures] = (matches, alone = false) => {
        replica.assertWritable();
        if (alone && !this.scheduler.idle) return false;
        this.ledger.retryReplica(matches, this.index, this.scheduler);
        return true;
      };
    // Seed root so `readdirSync('/')` works before `refreshIndex` runs.
    this.index.set('/', dirEntry());
    for (const entry of options.initialImage ?? []) {
      this.index.set(entry.path, imageEntry(entry));
      if (entry.kind === 'link') this.links++;
      // A directory's 0 and 0: stored before directories had times.
      if (entry.kind !== 'dir' || entry.mtime !== 0 || entry.atime !== 0)
        this.times.set(entry.path, { atime: entry.atime, mtime: entry.mtime });
      if (entry.kind === 'file') this.content.set(entry.path, entry.bytes);
    }
    for (const path of this.index.keys()) linkChild(this.index, path);
  }

  /** Worker-only mount/index/preload; paired surface owns write-through (ADR-0072/0402). */
  static async init(
    paired?: PairedAsyncSurface,
    root?: FileSystemDirectoryHandle,
    options: { readonly ioReportTimeoutMs?: number } = {},
  ): Promise<OpfsFsSync> {
    const ioReportTimeoutMs = options.ioReportTimeoutMs;
    if (!OpfsFsSync.isSupported()) {
      throw new NotImplementedError(
        'OpfsFsSync',
        'sync OPFS only available inside a Web Worker realm',
      );
    }
    let dir = root;
    if (dir === undefined) {
      if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
        throw new VfsError('EPERM', '/', 'OPFS navigator.storage.getDirectory unavailable');
      }
      dir = await navigator.storage.getDirectory();
    }
    const instance = new OpfsFsSync(dir, paired, { ioReportTimeoutMs });
    const fresh = await walkOpfsTree(dir, paired ? instance.content : undefined);
    for (const [path, entry] of fresh) instance.index.set(path, entry);
    return instance;
  }

  /** Explicit content refresh publishes bytes only after every read succeeds. */
  async preloadContent(): Promise<void> {
    if (this.replica)
      throw new NotImplementedError(
        'OpfsFsSync.preloadContent.replica',
        'replica has no external per-file surface',
      );
    const surface = this.asyncSurface;
    if (!surface) return;
    const fresh = new Map<string, Uint8Array>();
    try {
      await Promise.all(
        [...this.index].map(async ([path, entry]) => {
          if (entry.kind === 'file') fresh.set(path, await surface.readFile(path));
        }),
      );
    } catch (cause) {
      throw new OpfsPreloadError(cause);
    }
    this.content.clear();
    for (const [path, bytes] of fresh) this.content.set(path, bytes);
  }

  /** Per-file mode: rebuild metadata after external paired writes. */
  async refreshIndex(): Promise<void> {
    if (this.replica)
      throw new NotImplementedError(
        'OpfsFsSync.refreshIndex.replica',
        'replica has no external per-file surface',
      );
    const fresh = await walkOpfsTree(this.root);
    this.index.clear();
    for (const [k, v] of fresh) this.index.set(k, v);
  }

  private async resolveParent(path: string): Promise<FileSystemDirectoryHandle> {
    let dir: FileSystemDirectoryHandle = this.root;
    for (const part of segments(dirname(path))) {
      dir = await dir.getDirectoryHandle(part, { create: false });
    }
    return dir;
  }

  /** Drain-task sibling of {@link resolveParent} through the drain-scoped
   * dir-handle cache (ADR-0358). Persist tasks only — `ensureHandle`'s
   * pre-warm path stays uncached (it runs outside any drain lifetime). */
  private resolveParentCached(path: string): Promise<FileSystemDirectoryHandle> {
    return this.scheduler.dirHandles.resolveDir(this.root, segments(dirname(path)), () => false);
  }

  private async persistDirectoryPath(path: string, recursive: boolean): Promise<void> {
    const parts = segments(path);
    // reuse:false — a create-chain must hit the live tree like main's fresh
    // walk (row-f differential); it still re-populates the cache.
    await this.scheduler.dirHandles.resolveDir(
      this.root,
      parts,
      (index) => recursive || index === parts.length - 1,
      false,
    );
  }

  /** Per-file mode: acquire a native handle for explicit prewarming. */
  private async ensureHandle(path: string, create: boolean): Promise<FileSystemSyncAccessHandle> {
    const normalized = normalizeAbsolute(path);
    const existing = this.handles.get(normalized);
    if (existing) return existing;
    const parent = await this.resolveParent(normalized);
    // `normalized` = normalizeAbsolute(path) (#10) — basenameNormalized skips the
    // redundant normalize pass.
    const file = await parent.getFileHandle(basenameNormalized(normalized), { create });
    const handle = await file.createSyncAccessHandle();
    this.handles.set(normalized, handle);
    // Pre-warm also indexes a brand-new path (e.g. `openSync(p, create=true)`).
    if (!this.index.has(normalized)) {
      this.index.set(normalized, fileEntry(handle.getSize()));
      this.attachChild(normalized);
    }
    return handle;
  }

  /** Lets the next writer in before the realm ends; `false` with native I/O under way: only that end tells it is over. */
  release(): boolean {
    return this.scheduler.idle && this.replica?.release?.() === true;
  }

  /** Per-file native prewarm; ordinary reads use the eager content cache. */
  async openSync(path: string, create = false): Promise<void> {
    if (this.replica)
      throw new NotImplementedError(
        'OpfsFsSync.openSync.replica',
        'replica has no external per-file surface',
      );
    if (create) assertNotCrswapReserved(normalizeAbsolute(path));
    await this.ensureHandle(path, create);
  }

  /** Releases all open sync access handles. Idempotent. */
  closeAll(): void {
    this.replica?.closeAfter(this.scheduler.settledBarrier());
    for (const handle of this.handles.values()) handle.close();
    this.handles.clear();
  }

  private timesOf(path: string): { readonly atime: number; readonly mtime: number } {
    return this.times.get(path) ?? { atime: this.opened, mtime: this.opened };
  }

  private stampDirectory(path: string): void {
    const now = VFS_P.DateNow();
    this.times.set(path, { atime: this.times.get(path)?.atime ?? now, mtime: now });
  }

  /** `path` is a new entry of its parent, whose mtime it changes. */
  private attachChild(path: string): void {
    linkChild(this.index, path);
    this.stampDirectory(dirnameNormalized(path));
  }

  /** `path`, still indexed, leaves its parent, whose mtime it changes. */
  private detachChild(path: string): void {
    unlinkChild(this.index, path);
    this.stampDirectory(dirnameNormalized(path));
  }

  /** Remove a cached subtree and release any native prewarm handles. */
  private removeSubtree(path: string): void {
    const entry = this.index.get(path);
    if (!entry) return;
    if (entry.kind === 'dir' && entry.children) {
      // Snapshot — recursion mutates `children`.
      for (const name of [...entry.children]) {
        const childPath = path === '/' ? `/${name}` : `${path}/${name}`;
        this.removeSubtree(childPath);
      }
    }
    uncountChild(this.index, path);
    const handle = this.handles.get(path);
    if (handle) {
      try {
        handle.close();
      } catch {
        // Closing a stale handle is best-effort.
      }
      this.handles.delete(path);
    }
    if (entry.kind === 'link') this.links--;
    unlinkEntry(entry, this.content.get(path), this.timesOf(path));
    this.index.delete(path);
    this.times.delete(path);
    // Drop cached content (ADR-0072) so a re-created path can't read stale
    // bytes from a prior incarnation.
    this.content.delete(path);
  }

  /** Per-file mkdir effect; the shared ledger owns failures. */
  private persistMkdirAsync(path: string, recursive: boolean): void {
    // Scope = the WHOLE chain this persist may create ('/a','/a/b','/a/b/c'
    // for a recursive mkdir), never just the leaf: a later '/a/f' write's
    // ancestor walk must find '/a' in the scheduler registry or it races the
    // chain create — OpfsVfs.writeFile resolves parents with create:false →
    // NotFoundError → torn tree (ADR-0358 ancestor gating). Non-recursive
    // creates only the leaf (parents pre-exist), so its scope stays the leaf.
    let paths: readonly string[];
    if (recursive) {
      const chain: string[] = [];
      let prefix = '';
      for (const part of segments(path)) {
        prefix = `${prefix}/${part}`;
        chain.push(prefix);
      }
      paths = chain;
    } else {
      paths = [path];
    }
    this.enqueuePending({ paths, op: 'mkdir' }, async (operation) => {
      try {
        await this.persistDirectoryPath(path, recursive);
        this.ledger.heal(path, operation.sequence, true);
        // A persisted dir proves its ancestors exist on disk too — heal any
        // stale ancestor mkdir failure.
        this.ledger.healAncestors(path, operation.sequence);
      } catch (err) {
        // Mirror already reflects intent; a failed persist (quota, perm)
        // reconciles on next refresh — but the divergence is RECORDED so a
        // durability-gated caller (install stamp) can refuse to trust it.
        // Rethrow = the scheduler's failure-settle signal (ADR-0359); it
        // never escapes the scheduler.
        this.ledger.record(path, 'mkdir', err, operation.sequence);
        throw err;
      }
    });
  }

  /** Per-file removal; an absent native path is already durable removal. */
  private persistRmAsync(path: string, recursive: boolean): void {
    this.enqueuePending({ paths: [path], op: 'rm' }, async (operation) => {
      try {
        const parent = await this.resolveParentCached(path);
        await parent.removeEntry(basename(path), { recursive });
        // A durably-removed subtree heals EVERY ledger entry under it: disk
        // and mirror now agree the paths are gone, so an unhealed child write
        // failure is moot — leaving it would make a durable tree look torn
        // and wrongly skip/revoke install stamps.
        this.ledger.clearUnder(path, operation.sequence);
      } catch (err) {
        // See `persistMkdirAsync` — mismatch reconciles on refresh; recorded
        // meanwhile. A missing OPFS entry is already-removed = success.
        if ((err as { name?: string }).name === 'NotFoundError') {
          this.ledger.clearUnder(path, operation.sequence);
          return;
        }
        // Rethrow = failure-settle signal (see persistMkdirAsync).
        this.ledger.record(path, 'rm', err, operation.sequence);
        throw err;
      }
    });
  }

  existsSync(path: string): boolean {
    const normalized = normalizeAbsolute(path);
    const entry = followed(this.index.get(normalized), normalized);
    if (entry === undefined && this.links > 0) {
      try {
        assertMissWalk(this.index, normalized, path);
      } catch (error) {
        if ((error as VfsError).code === 'ELINK') throw error;
      }
    }
    return entry !== undefined;
  }

  openFileSync(path: string): OpenFile {
    this.statSync(path);
    return openEntry(this, this.index, normalizeAbsolute(path));
  }

  /** Index entries that are links: a miss looks for one above it only while any exist. */
  private links = 0;

  /** Hands the cache's bytes out: a later range write copies them once before extending. */
  readFileBytesSync(path: string): Uint8Array {
    const bytes = this.fileContent(path);
    this.roomOf.delete(bytes);
    return bytes;
  }

  /** ADR-0576: a copy of the authoritative cache's range; the disk lags it until write-through drains. */
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return new Uint8Array(sliceReadRange(this.fileContent(path), position, length));
  }

  /**
   * ADR-0576 §2: the cache in place. The files layout hands the bytes to the write-through task (the next
   * range write copies them once); the replica layout captures each path once per batch (ADR-0358).
   */
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    assertWriteRange(position);
    this.replica?.assertWritable();
    const normalized = normalizeAbsolute(path);
    const current = this.fileContent(path);
    const start = position ?? current.byteLength;
    if (data.byteLength === 0) return start; // Linux: no bytes, no change
    const end = start + data.byteLength;
    const size = Math.max(current.byteLength, end);
    let room = this.roomOf.get(current);
    if (room === undefined || room.byteLength < size) {
      room = new Uint8Array(Math.max(size, current.byteLength * 2));
      room.set(current);
    }
    room.set(data, start);
    const next = room.subarray(0, size);
    if (this.replica) this.roomOf.set(next, room);
    this.stampContent(normalized, next);
    return end;
  }

  /** `fsync`; `EIO` = a save of it, an entry in it or a directory above it failed. Replica, nothing unsaved or
   * `now`: answered now, the ops before it go in the next spaced batch (ADR-0682). Else: the drain. */
  syncFile(path: string, now = false): Promise<void> | undefined {
    const normalized = normalizeAbsolute(path);
    const at = (p: string) =>
      p === normalized ||
      p === '/' ||
      normalized.startsWith(`${p}/`) ||
      dirnameNormalized(p) === normalized;
    const eio = () => new VfsError('EIO', path, `EIO: i/o error, fsync '${path}'`);
    if (this.replica && (now || this.ledger.failures.size === 0)) {
      this.scheduler.requestSync(); // first: a rewrite healing a failure goes, held or not
      for (const failed of this.ledger.failures.keys()) if (at(failed)) throw eio();
      return undefined;
    }
    // Both barriers at the call: the ops before it, not the writes after.
    return Promise.all([this.fence(), this.flush()]).then(([, report]) => {
      if (report.anyFailure?.(at)) throw eio();
    });
  }

  private fileContent(path: string): Uint8Array {
    const normalized = normalizeAbsolute(path);
    const entry = followed(this.index.get(normalized), normalized);
    if (!entry) {
      assertMissWalk(this.index, normalized, path);
      throw new VfsError('ENOENT', path);
    }
    if (entry.kind === 'dir') throw new VfsError('EISDIR', path);
    return this.readCachedContent(normalized, path);
  }

  private readCachedContent(normalized: string, reportPath: string): Uint8Array {
    const bytes = this.content.get(normalized);
    if (bytes === undefined) {
      throw new VfsError('EIO', reportPath, `OPFS content is unavailable: ${reportPath}`);
    }
    return bytes;
  }

  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.replica?.assertWritable();
    const normalized = normalizeAbsolute(path);
    assertNotCrswapReserved(normalized);
    // `normalized` (#10) — skip dirname's redundant normalize.
    const parent = dirnameNormalized(normalized);
    const parentEntry = this.index.get(parent);
    // Errors name the TARGET path (Node parity); a file on the parent chain
    // is ENOTDIR, a missing chain is ENOENT.
    if (!parentEntry) {
      assertMissWalk(this.index, normalized, path);
      throw new VfsError('ENOENT', path);
    }
    if (parentEntry.kind === 'link') throw linkAt(parent);
    if (parentEntry.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    if (followed(this.index.get(normalized), normalized)?.kind === 'dir')
      throw new VfsError('EISDIR', path);
    // In-cache write (ADR-0072): ONE defensive copy shared by the content
    // cache and the async write-through (#3, perf audit 2026-06-05: 2N->N
    // copies/write). This single entry-point copy is the SOLE barrier
    // severing the caller buffer (and WASI fd_write's in-place reuse, fd.ts:88)
    // from cached content — readFileBytesSync returns the cache by reference.
    // NEVER cache `data` directly; merging the two slices is safe, dropping the
    // copy is the regression (Q-2026-06-06-319 aliasing gate, verdict
    // safe-to-proceed). The write-through consumer (OpfsVfs.writeFile) is
    // read-only, so the two surfaces can share one copy. `new Uint8Array`, never
    // `.slice()`: a Buffer's `slice` is a view, as Node's.
    // TODO(backlog: perf/opfs-writefilesync-shared-slice)
    this.stampContent(normalized, new Uint8Array(data), mode);
  }

  /** `bytes` become the file's content: times, index, the parent's dirents, then the write-through. */
  private stampContent(normalized: string, bytes: Uint8Array, mode?: number): void {
    this.content.set(normalized, bytes);
    const previousTimes = this.times.get(normalized);
    const now = VFS_P.DateNow();
    const mtime = Math.max(now, (previousTimes?.mtime ?? 0) + 1);
    this.times.set(normalized, { atime: previousTimes?.atime ?? now, mtime });
    const previous = this.index.get(normalized);
    if (previous) {
      // The same entry, its mode kept: an open file sees the write.
      previous.size = bytes.byteLength;
      previous.metadata.ctime = now;
    } else {
      this.index.set(normalized, fileEntry(bytes.byteLength, mode, now));
      this.attachChild(normalized);
    }
    this.enqueueWriteThrough(normalized, bytes);
  }

  /** Register the already-applied write with the one drain owner. */
  // TODO(backlog: vfs/opfs-persist-by-range) the whole file per op
  private enqueueWriteThrough(normalized: string, data: Uint8Array): void {
    const surface = this.asyncSurface;
    if (!surface) return;
    this.enqueuePending({ paths: [normalized], op: 'write' }, async (operation) => {
      try {
        await surface.writeFile(normalized, data);
        this.ledger.heal(normalized, operation.sequence);
        // A persisted write proves every ANCESTOR directory exists on disk:
        // OpfsVfs.writeFile no longer creates parents, so success itself is the
        // proof. Heal stale ancestor mkdir failures, else a durable tree can
        // wrongly revoke its install stamp.
        this.ledger.healAncestors(normalized, operation.sequence);
      } catch (err) {
        // Persist failure (quota, perm) leaves OPFS behind the cache; next
        // refreshIndex/preload reconciles. Cache stays correct for sync
        // callers in this realm — but the divergence is RECORDED: a caller
        // that promises durability (install stamp) must be able to see it.
        // Rethrow = failure-settle signal (see persistMkdirAsync).
        this.ledger.record(normalized, 'write', err, operation.sequence);
        throw err;
      }
    });
  }

  private enqueuePending(
    operation: { readonly paths: readonly string[]; readonly op: PersistFailure['op'] },
    task: (operation: PersistOperation) => Promise<void>,
  ): void {
    // ADR-0358: bounded per-path parallel lanes replace the ADR-0187 global
    // FIFO. Same-path order, ancestor-chain gating and rm/rename subtree
    // fences live in the scheduler; "durable stamp implies durable tree" is
    // delivered by the install stamp's explicit full {@link fence} plus the
    // persist-failure ledger gate. A ready op still starts SYNCHRONOUSLY so
    // it captures its already-defensively-copied bytes before the caller can
    // reuse a buffer.
    this.scheduler.enqueue(operation.op, operation.paths, this.replica ? undefined : task);
  }

  /** Capture final batch state before any async native work; no queued byte mirror. */
  private replicaImage(path: string): ReplicaImage {
    const entry = this.index.get(path);
    if (!entry) throw new VfsError('EIO', path, 'Replica image lost an indexed path');
    const times = this.timesOf(path);
    return entryImage(path, entry, times, () => new Uint8Array(this.readCachedContent(path, path)));
  }

  /** A batch's records and the ops its header lists: its own and the carried failures, none under a
   * root it deletes. */
  private captureReplicaRecords(own: readonly PersistOperation[], carried: PersistOperation[]) {
    const operations = [...own, ...carried];
    const touched = new Set(operations.flatMap((operation) => operation.paths));
    const removed = new Set<string>();
    for (const { op, paths } of operations)
      for (const path of paths)
        if (op === 'rm' || op === 'rename' || !this.index.has(path)) removed.add(path);
    // A carried path moved into keeps its subtree failure past a later write's.
    for (const [path = ''] of carried.map(({ paths }) => paths))
      if (this.ledger.failures.get(path)?.subtreeSequence !== undefined) removed.add(path);
    const roots = new Set<string>();
    const covered = (path: string, self: boolean) => {
      for (let parent = path; ; parent = dirnameNormalized(parent)) {
        if ((self || parent !== path) && roots.has(parent)) return true;
        if (parent === '/') return false;
      }
    };
    for (const path of [...removed].sort((a, b) => a.length - b.length))
      if (!covered(path, true)) roots.add(path);
    const current = new Set<string>();
    for (const path of touched) {
      // A removal changes its parent's time: the nearest directory left is written too.
      let parent = path;
      while (!this.index.has(parent)) parent = dirnameNormalized(parent);
      for (;;) {
        current.add(parent);
        if (parent === '/') break;
        parent = dirnameNormalized(parent);
      }
    }
    const records: ReplicaRecord[] = [
      ...[...roots].map((path) => ({ kind: 'delete' as const, path })),
      ...[...current]
        .sort((a, b) => a.length - b.length || a.localeCompare(b))
        .map((path) => this.replicaImage(path)),
    ];
    const mutations = operations.map((op) => ({
      ...op,
      paths: op.paths.filter((path) => !covered(path, false)),
    }));
    return { records, mutations };
  }

  private async persistReplicaBatch(operations: readonly PersistOperation[]): Promise<void> {
    const replica = this.replica;
    const last = operations.at(-1);
    if (!replica || !last) throw new Error('Invalid replica batch');
    try {
      const { records, mutations } = this.captureReplicaRecords(operations, this.ledger.carried());
      const unsaved = this.ledger.failures.size > 0;
      const result = await replica.commit(mutations, records, unsaved, (held) =>
        [...this.index.keys()]
          .sort((a, b) => a.length - b.length || a.localeCompare(b))
          .map((path) => held.get(path) ?? this.replicaImage(path)),
      );
      if (result.base) {
        // A complete image also proves absent paths and earlier failed state.
        for (const path of this.ledger.failures.keys()) this.ledger.heal(path, last.sequence);
      } else this.ledger.healLanded(records, last.sequence);
    } catch (error) {
      this.ledger.recordBatch(operations, error, this.scheduler.syncedThrough);
      throw error;
    }
  }

  /** Private pairing bridge; errors belong to these admitted operations only. */
  persistMutation(apply: () => void): Promise<void> {
    return this.scheduler.afterMutations(apply);
  }

  /** Until the returned call nothing is saved but a {@link flush}, {@link fence}, sync request. */
  readonly holdSaving = () => this.scheduler.hold();
  /** Replica `stat`: an op pending at `path`, above it or directly inside it (ADR-0643 §7). */
  hasPendingInside(path: string): boolean {
    return this.scheduler.hasPendingFor(path, true);
  }

  /** A replica read sees the writes before it that can change its answer (ADR-0643 §7). */
  readBarrier(path: string, children: boolean): Promise<void> | undefined {
    if (this.scheduler.hasPendingFor(path, children)) return this.scheduler.reportingBarrier();
  }

  /** Bounded reporting, never real-settle release; full ledger, sampled report. */
  async flush(options?: FlushOptions): Promise<PersistFailureReport> {
    const onProgress = options?.onProgress;
    if (onProgress !== undefined) this.scheduler.observeFlushProgress(onProgress);
    await this.scheduler.reportingBarrier();
    return this.ledger.report();
  }

  /** Installer eligibility only; equality still requires a fresh native read (ADR-0392). A
   * pending op at the path or above it makes it unclean; a child's op leaves its directory clean. */
  isPersistenceClean(path: string): boolean {
    const normalized = normalizeAbsolute(path);
    if (
      !this.asyncSurface ||
      !this.index.has(normalized) ||
      this.scheduler.hasPendingAtOrAbove(normalized)
    )
      return false;
    for (const failed of this.ledger.failures.keys()) {
      if (failed === normalized || failed === '/' || normalized.startsWith(`${failed}/`))
        return false;
    }
    return true;
  }

  /**
   * ADR-0358 stamp full fence: resolves once EVERY persist op enqueued before
   * this call has REALLY settled (success or failure) — cap-queued ops and
   * ops past their report timeout included. {@link flush}'s bounded reporting
   * is NOT this barrier. Never rejects. Caller: install-stamp `promote()`,
   * immediately before its trusted-stamp write (one per transition).
   */
  fence(): Promise<void> {
    return this.scheduler.settledBarrier();
  }

  /**
   * Editor-save fast path mirroring {@link MemoryFsSync.loadFixture}, but
   * routed through {@link writeFileSync} so saves land in the content cache
   * and flow through to OPFS — keeping the editor->runtime view coherent on
   * the OPFS backend (ADR-0072).
   */
  loadFixture(files: Readonly<Record<string, string>>): void {
    const enc = new TextEncoder();
    for (const [path, content] of Object.entries(files)) {
      const normalized = normalizeAbsolute(path);
      const dir = dirnameNormalized(normalized);
      if (dir !== '/' && !this.index.has(dir)) {
        this.mkdirSync(dir, { recursive: true });
      }
      this.writeFileSync(normalized, enc.encode(content));
    }
  }

  statSync(path: string, follow = true): FsStat {
    const normalized = normalizeAbsolute(path);
    const raw = this.index.get(normalized);
    const entry = follow ? followed(raw, normalized) : raw;
    if (!entry) {
      assertMissWalk(this.index, normalized, path);
      throw new VfsError('ENOENT', path);
    }
    // OPFS exposes no native mtime to the sync surface (ADR-0029).
    return opfsStat(entry, this.timesOf(normalized));
  }

  statSyncOrNull(path: string): FsStat | null {
    // Non-throwing stat (ADR-0083): null on an absent warm-index entry, else
    // the same statSync path (live-handle size + utimes-side-table mtime).
    // One normalize; statSync re-normalizes the already-normalized arg cheaply
    // via the #10 fast-path.
    const norm = normalizeAbsolute(path);
    if (!this.existsSync(norm)) return null;
    return this.statSync(norm);
  }

  lstatSync(path: string): FsStat {
    return this.statSync(path, false);
  }

  readlinkSync(path: string): string {
    const normalized = normalizeAbsolute(path);
    const entry = this.index.get(normalized);
    if (!entry) assertMissWalk(this.index, normalized, path);
    if (!entry) throw new VfsError('ENOENT', path);
    if (entry.kind !== 'link') throw new VfsError('EINVAL', path);
    return entry.target as string;
  }

  realpathSync(path: string): string {
    this.statSync(path);
    return normalizeAbsolute(path);
  }

  /** A link only the replica layout persists (the native per-file tree has no link). */
  symlinkSync(target: string, path: string): void {
    if (!this.replica) throw new NotImplementedError('opfs.files.symlink');
    this.replica.assertWritable();
    const normalized = normalizeAbsolute(path);
    assertNotCrswapReserved(normalized);
    const parent = dirnameNormalized(normalized);
    const parentEntry = this.index.get(parent);
    if (!parentEntry) assertMissWalk(this.index, normalized, path);
    if (!parentEntry) throw new VfsError('ENOENT', path);
    if (parentEntry.kind === 'link') throw linkAt(parent);
    if (parentEntry.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    if (normalized === '/' || this.index.has(normalized)) throw new VfsError('EEXIST', path);
    this.index.set(normalized, linkEntry(target));
    this.links++;
    const now = VFS_P.DateNow();
    this.times.set(normalized, { atime: now, mtime: now });
    this.attachChild(normalized);
    this.scheduler.enqueue('write', [normalized]);
  }

  /** Permission bits; on the per-file layout memory-only, as its times (ADR-0029). */
  chmodSync(path: string, mode: number): void {
    this.replica?.assertWritable();
    const normalized = normalizeAbsolute(path);
    const entry = followed(this.index.get(normalized), normalized);
    if (!entry) assertMissWalk(this.index, normalized, path);
    if (!entry) throw new VfsError('ENOENT', path);
    const bits = mode & PERMISSION_BITS;
    const changed = entry.mode !== bits;
    entry.mode = bits;
    entry.metadata.ctime = VFS_P.DateNow();
    // The replica keeps bits, not ctime: the same bits again persist nothing new.
    if (this.replica && changed)
      this.scheduler.enqueue(entry.kind === 'dir' ? 'mkdir' : 'write', [normalized]);
  }

  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.utimes(path, atimeMs, mtimeMs, false);
  }

  utimes(path: string, atimeMs: number, mtimeMs: number, follow = true): void {
    this.replica?.assertWritable();
    const normalized = normalizeAbsolute(path);
    if (follow) followed(this.index.get(normalized), normalized);
    if (!this.index.has(normalized)) {
      assertMissWalk(this.index, normalized, path);
      throw new VfsError('ENOENT', path);
    }
    this.times.set(normalized, { atime: atimeMs, mtime: mtimeMs });
    const entry = this.index.get(normalized);
    if (entry) entry.metadata.ctime = VFS_P.DateNow();
    const isDirectory = entry?.kind === 'dir';
    // An op of its own would make all below unsaved.
    if (this.replica && !(isDirectory && this.scheduler.willSaveDirectory(normalized)))
      this.scheduler.enqueue(isDirectory ? 'mkdir' : 'write', [normalized]);
  }

  /** Cached immediate dirents, sorted and frozen. */
  readdirSync(path: string): readonly VfsDirent[] {
    const normalized = normalizeAbsolute(path);
    const entry = followed(this.index.get(normalized), normalized);
    if (!entry) {
      assertMissWalk(this.index, normalized, path);
      throw new VfsError('ENOENT', path);
    }
    if (entry.kind !== 'dir') throw new VfsError('ENOTDIR', path);
    if (!entry.children) return [];
    if (entry.sortedDirents != null) return entry.sortedDirents;
    const dirents: VfsDirent[] = [];
    for (const name of [...entry.children].sort()) {
      const childPath = normalized === '/' ? `/${name}` : `${normalized}/${name}`;
      const childEntry = this.index.get(childPath);
      // A child listed in `entry.children` should always have an `index`
      // entry — the two are maintained in lockstep. Defensive fallback:
      // treat an orphaned name as a file with unknown size.
      const isDir = childEntry?.kind === 'dir';
      const isLink = childEntry?.kind === 'link';
      dirents.push({ name, isFile: !isDir && !isLink, isDirectory: isDir, isSymbolicLink: isLink });
    }
    // Cache the sorted, kind-resolved list (perf audit 2026-06-05). Frozen so
    // callers can't mutate the shared array.
    const frozen = Object.freeze(dirents);
    entry.sortedDirents = frozen;
    return frozen;
  }

  /** Apply mkdir synchronously, then register its persistence footprint. */
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number } = {}): void {
    this.replica?.assertWritable();
    const recursive = options.recursive ?? false;
    const normalized = normalizeAbsolute(path);
    assertNotCrswapReserved(normalized);
    const parts = segments(normalized);
    if (parts.length === 0) {
      // mkdir('/'): root always exists.
      if (!recursive) throw new VfsError('EEXIST', path);
      return;
    }
    let cumulative = '';
    for (let i = 0; i < parts.length; i++) {
      cumulative = `${cumulative}/${parts[i]}`;
      const existing = this.index.get(cumulative);
      if (existing) {
        const last = i === parts.length - 1;
        if (existing.kind === 'link' && (!last || recursive)) throw linkAt(cumulative);
        // Full target path in the error (Node parity: `mkdir 'plain.txt/sub'`).
        if (existing.kind !== 'dir') {
          throw new VfsError(i === parts.length - 1 ? 'EEXIST' : 'ENOTDIR', path);
        }
        if (i === parts.length - 1 && !recursive) {
          throw new VfsError('EEXIST', path);
        }
        continue;
      }
      if (!recursive && i < parts.length - 1) {
        // Missing parent still names the TARGET (same rule as ENOTDIR above).
        throw new VfsError('ENOENT', path);
      }
      this.index.set(cumulative, dirEntry(options.mode));
      this.stampDirectory(cumulative);
      this.attachChild(cumulative);
    }
    // Mirror is source of truth for sync callers; OPFS catches up best-effort.
    this.persistMkdirAsync(normalized, recursive);
  }

  /** Apply removal synchronously, preserving the mounted root. */
  rmSync(path: string, options: { recursive?: boolean; force?: boolean } = {}): void {
    this.replica?.assertWritable();
    const recursive = options.recursive ?? false;
    const force = options.force ?? false;
    const normalized = normalizeAbsolute(path);
    if (normalized === '/') {
      if (recursive) {
        // Clear root's children, keep the root entry. Persist per-child:
        // OPFS `removeEntry` cannot target the root itself, so a single
        // persistRmAsync('/') was a silent on-disk no-op.
        const rootEntry = this.index.get('/');
        if (rootEntry?.children) {
          const names = [...rootEntry.children];
          for (const name of names) {
            this.removeSubtree(`/${name}`);
          }
          rootEntry.sortedDirents = null; // subtree removed — invalidate root cache
          this.stampDirectory('/');
          for (const name of names) {
            this.persistRmAsync(`/${name}`, true);
          }
        }
        return;
      }
      throw new VfsError('EPERM', '/');
    }
    const entry = this.index.get(normalized);
    if (!entry) {
      // ENOTDIR (path through a file) throws even under `force` — Node's
      // force suppresses only ENOENT (verified against real Node, 2026-07-05).
      assertMissWalk(this.index, normalized, path);
      if (force) return;
      throw new VfsError('ENOENT', path);
    }
    if (entry.kind === 'dir' && entry.children && entry.children.size > 0 && !recursive) {
      // Match Node `fs.rmSync` ENOTEMPTY message — single code across backends.
      throw new VfsError('ENOTEMPTY', path, `ENOTEMPTY: directory not empty, rmdir '${path}'`);
    }
    this.detachChild(normalized);
    this.removeSubtree(normalized);
    this.persistRmAsync(normalized, recursive);
  }

  copyFileSync(src: string, dst: string): void {
    this.replica?.assertWritable();
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    const srcEntry = followed(this.index.get(s), s);
    if (!srcEntry) {
      assertMissWalk(this.index, s, src);
      throw new VfsError('ENOENT', src);
    }
    if (srcEntry.kind === 'dir') throw new VfsError('EISDIR', src);
    const dstEntry = followed(this.index.get(d), d);
    if (dstEntry && dstEntry.kind === 'dir') throw new VfsError('EISDIR', dst);
    const parent = dirname(d);
    const parentEntry = this.index.get(parent);
    if (!parentEntry) {
      assertMissWalk(this.index, d, dst);
      throw new VfsError('ENOENT', dst);
    }
    if (parentEntry.kind === 'link') throw linkAt(parent);
    if (parentEntry.kind !== 'dir') throw new VfsError('ENOTDIR', dst);
    const bytes = new Uint8Array(this.readCachedContent(s, src));
    // writeFileSync updates content/index/attachChild + enqueues OPFS write-through.
    this.writeFileSync(d, bytes);
    // Node's copyFile keeps the source's mode (per-file layout: memory-only, as times).
    (this.index.get(d) as IndexEntry).mode = srcEntry.mode;
    // A copy is a new file → dst mtime = now (ADR-0090; OPFS mtime via side-table).
    const now = VFS_P.DateNow();
    this.utimes(d, now, now);
  }

  cpSync(src: string, dst: string, options: { recursive?: boolean } = {}): void {
    this.replica?.assertWritable();
    const recursive = options.recursive ?? false;
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    const srcEntry = this.index.get(s);
    if (!srcEntry) {
      assertMissWalk(this.index, s, src);
      throw new VfsError('ENOENT', src);
    }
    if (srcEntry.kind === 'link') {
      // `cp -R` copies a link as a link, its target verbatim.
      const existing = this.index.get(d);
      if (existing?.kind === 'dir') throw new VfsError('EISDIR', dst);
      if (existing) this.rmSync(d);
      this.symlinkSync(srcEntry.target as string, d);
      return;
    }
    if (srcEntry.kind === 'file') {
      this.copyFileSync(s, d);
      return;
    }
    if (!recursive) throw new VfsError('EISDIR', src);
    // Guard against copying a dir into its own subtree (`cp -r a a`, `cp -r a
    // a/b`) — without it the recursion never terminates → stack overflow.
    // Matches `renameSync`'s into-subtree EINVAL.
    if (d === s || d.startsWith(`${s}/`)) throw new VfsError('EINVAL', src);
    this.mkdirSync(d, { recursive: true, mode: srcEntry.mode });
    // Fail-fast: a child failure propagates; entries copied before remain.
    for (const name of [...(srcEntry.children ?? [])].sort()) {
      this.cpSync(`${s}/${name}`, `${d}/${name}`, { recursive: true });
    }
  }

  renameSync(src: string, dst: string): void {
    this.replica?.assertWritable();
    const s = normalizeAbsolute(src);
    const d = normalizeAbsolute(dst);
    assertNotCrswapReserved(d);
    if (s === '/') throw new VfsError('EINVAL', src);
    const srcEntry = this.index.get(s);
    if (!srcEntry) {
      assertMissWalk(this.index, s, src);
      throw new VfsError('ENOENT', src);
    }
    if (s === d) return;
    if (srcEntry.kind === 'dir' && d.startsWith(`${s}/`)) throw new VfsError('EINVAL', src);
    // The target an ancestor of the source (Linux's rename trap).
    if (s.startsWith(`${d}/`)) throw new VfsError('ENOTEMPTY', dst);
    const dstParent = dirname(d);
    const dstParentEntry = this.index.get(dstParent);
    if (!dstParentEntry) {
      assertMissWalk(this.index, d, dst);
      throw new VfsError('ENOENT', dst);
    }
    if (dstParentEntry.kind === 'link') throw linkAt(dstParent);
    if (dstParentEntry.kind !== 'dir') throw new VfsError('ENOTDIR', dst);
    const dstEntry = this.index.get(d);
    if (dstEntry) {
      if (srcEntry.kind !== 'dir' && dstEntry.kind === 'dir') throw new VfsError('EISDIR', dst);
      if (srcEntry.kind === 'dir' && dstEntry.kind !== 'dir') throw new VfsError('ENOTDIR', dst);
      if (dstEntry.kind === 'dir' && dstEntry.children && dstEntry.children.size > 0) {
        throw new VfsError('ENOTEMPTY', dst);
      }
      // File overwrite or empty-dir replace: drop the dst subtree from all maps.
      this.detachChild(d);
      this.removeSubtree(d);
    }
    // Snapshot the src subtree paths BEFORE mutating, then re-key index /
    // content / times across each — preserving the entry objects so the
    // `times` mtime survives (the ADR-0090 win). Open handles point at the
    // OLD on-disk file (which the async persist removes), so close+drop them;
    // a fresh handle opens lazily on next access.
    const moved = [...this.index.keys()]
      .filter((p) => p === s || p.startsWith(`${s}/`))
      .sort((a, b) => segments(a).length - segments(b).length || a.localeCompare(b));
    this.detachChild(s);
    const dirCreates = new Set<string>();
    // A link moves only in the replica (the per-file tree has none): its new path is imaged.
    const linkMoves = new Set<string>();
    const fileMoves: Array<{
      readonly oldPath: string;
      readonly newPath: string;
      readonly bytes?: Uint8Array;
    }> = [];
    for (const oldP of moved) {
      const newP = d + oldP.slice(s.length);
      const entry = this.index.get(oldP);
      if (entry) {
        this.index.set(newP, entry);
        this.index.delete(oldP);
        entry.path &&= newP;
        if (entry.kind === 'dir') dirCreates.add(newP);
        if (entry.kind === 'link') linkMoves.add(newP);
      }
      const bytes = this.content.get(oldP);
      if (bytes !== undefined) {
        this.content.set(newP, bytes);
        this.content.delete(oldP);
      }
      if (entry?.kind === 'file') {
        fileMoves.push({
          oldPath: oldP,
          newPath: newP,
          ...(bytes !== undefined && !this.replica ? { bytes: new Uint8Array(bytes) } : {}),
        });
      }
      const t = this.times.get(oldP);
      if (t !== undefined) {
        this.times.set(newP, t);
        this.times.delete(oldP);
      }
      const h = this.handles.get(oldP);
      if (h !== undefined) {
        try {
          h.close();
        } catch {
          // Closing a stale handle is best-effort.
        }
        this.handles.delete(oldP);
      }
    }
    this.attachChild(d);
    this.persistRenameAsync(s, dirCreates, fileMoves, linkMoves);
  }

  /** Per-file rename effect; replica mode captures final images at admission. */
  private persistRenameAsync(
    srcRoot: string,
    dirCreates: ReadonlySet<string>,
    fileMoves: ReadonlyArray<{
      readonly oldPath: string;
      readonly newPath: string;
      readonly bytes?: Uint8Array;
    }>,
    linkMoves: ReadonlySet<string>,
  ): void {
    const surface = this.asyncSurface;
    const moved = [srcRoot, ...dirCreates, ...fileMoves.map((m) => m.newPath), ...linkMoves];
    this.enqueuePending(
      {
        paths: [...new Set(moved)],
        op: 'rename',
      },
      async (operation) => {
        try {
          if (fileMoves.length > 0 && !surface) return;
          const orderedDirs = [...dirCreates].sort(
            (a, b) => segments(a).length - segments(b).length || a.localeCompare(b),
          );
          for (const dir of orderedDirs) {
            await this.persistDirectoryPath(dir, true);
            this.ledger.heal(dir, operation.sequence, true);
            this.ledger.healAncestors(dir, operation.sequence);
          }
          if (surface) {
            for (const move of fileMoves) {
              const bytes = move.bytes ?? (await surface.readFile(move.oldPath));
              await surface.writeFile(move.newPath, bytes);
            }
          }
          // Source removed AFTER the destinations wrote durably; already gone (NotFoundError)
          // is removed (as persistRmAsync): its durably-written destinations still heal below.
          try {
            if (surface) {
              await surface.rm(srcRoot, { recursive: true });
            } else {
              const parent = await this.resolveParentCached(srcRoot);
              await parent.removeEntry(basename(srcRoot), { recursive: true });
            }
          } catch (err) {
            if ((err as { name?: string }).name !== 'NotFoundError') throw err;
          }
          // A fully-persisted move heals both ledger sides (as `persistRmAsync`): else a
          // pre-rename write failure on a moved path would read as torn forever.
          for (const path of operation.paths) {
            if (path === srcRoot) continue;
            this.ledger.heal(path, operation.sequence, dirCreates.has(path));
            this.ledger.healAncestors(path, operation.sequence);
          }
          this.ledger.clearUnder(srcRoot, operation.sequence);
        } catch (err) {
          // Any source/destination can now differ from the atomic sync view.
          // Record the full move footprint so a root-scoped durability gate
          // cannot miss a cross-root rename; a later successful move heals it.
          // Rethrow = failure-settle signal (see persistMkdirAsync).
          this.ledger.recordOperation(operation, err);
          throw err;
        }
      },
    );
  }
}
