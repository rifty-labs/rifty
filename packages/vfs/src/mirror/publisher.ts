/**
 * Owner side of the VFS mirror (ADR-0628): wraps the raw store, so every mutation of it passes
 * here; after each one (thrown or not) it reads the touched paths back through `view` — the very
 * FsSync the owner's `fs.*` RPC handlers answer from — and commits them before returning. Reads
 * pass through. Only `root`'s subtree is mirrored; nothing is published until {@link cover}.
 */
import { VfsError } from '../errors.ts';
import type { FsSync } from '../fs-sync.ts';
import type { FlushOptions, PersistFailureReport } from '../opfs-sync-types.ts';
import { dirnameNormalized, normalizeAbsolute } from '../path.ts';
import type { FsStat } from '../stat-metadata.ts';
import type { VfsDirent } from '../types.ts';
import {
  DEFAULT_MIRROR_BYTES,
  GEN,
  HEAD,
  HEADER_BYTES,
  KIND_DIR,
  KIND_FILE,
  KIND_LINK,
  OP_DEL,
  OP_PUT,
  OP_ROOT,
  RECORD_BYTES,
  STATE,
  within,
} from './log.ts';

interface StoreExtras {
  flush?(options?: FlushOptions): Promise<PersistFailureReport | undefined>;
  fence?(): Promise<void>;
}

const encoder = new TextEncoder();
const EMPTY = new Uint8Array(0);

/** A path the store has not (ENOENT), or reaches only past a file or a link. */
function lstatOrNull(fs: FsSync, path: string): FsStat | null {
  try {
    return fs.lstatSync(path);
  } catch (error) {
    if (
      error instanceof VfsError &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELINK')
    )
      return null;
    throw error;
  }
}

function normalized(path: string): string | null {
  try {
    return normalizeAbsolute(path);
  } catch {
    return null;
  }
}

const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);

export class ShmMirrorPublisher implements FsSync {
  /** Handed to Workers only through the kernel's inheritance, never a guest-reachable value. */
  readonly buffer: SharedArrayBuffer;
  readonly flush?: (options?: FlushOptions) => Promise<PersistFailureReport | undefined>;
  readonly fence?: () => Promise<void>;
  readonly #inner: FsSync;
  readonly #ctrl: Int32Array;
  readonly #bytes: Uint8Array;
  readonly #data: DataView;
  #head = HEADER_BYTES;
  #root: string | null = null;
  #view: FsSync | null = null;
  #on = false;

  constructor(inner: FsSync & StoreExtras, bytes = DEFAULT_MIRROR_BYTES) {
    this.#inner = inner;
    this.buffer = new SharedArrayBuffer(bytes);
    this.#ctrl = new Int32Array(this.buffer, 0, HEADER_BYTES >> 2);
    this.#bytes = new Uint8Array(this.buffer);
    this.#data = new DataView(this.buffer);
    const { flush, fence } = inner;
    if (typeof flush === 'function') this.flush = (options) => flush.call(inner, options);
    if (typeof fence === 'function') this.fence = () => fence.call(inner);
  }

  /** Mirror `root`'s subtree as `view` answers it; `view` reads this store. */
  cover(root: string, view: FsSync): void {
    this.#root = normalizeAbsolute(root);
    this.#view = view;
    this.#reset();
  }

  /** Readers ask the owner again from the next call on (project close, owner shutdown). */
  uncover(): void {
    this.#root = null;
    this.#view = null;
    this.#reset();
  }

  /** `view` changed without a store mutation (an overlay mounted): publish it afresh. */
  resync(): void {
    if (this.#root !== null) this.#reset();
  }

  /**
   * One rewrite: a new generation holding `root`'s whole subtree, or off when it takes over half
   * the log (so a compaction is paid for by half a log of appends).
   */
  #reset(): void {
    const gen = Atomics.load(this.#ctrl, GEN);
    Atomics.store(this.#ctrl, GEN, gen + 1);
    this.#head = HEADER_BYTES;
    let on = false;
    try {
      on =
        this.#rooted() &&
        this.#walk(this.#root as string) &&
        this.#head <= this.#bytes.byteLength / 2;
    } catch {
      on = false;
    }
    this.#on = on;
    Atomics.store(this.#ctrl, HEAD, this.#head);
    Atomics.store(this.#ctrl, STATE, on ? 1 : 0);
    Atomics.store(this.#ctrl, GEN, gen + 2);
  }

  /** Root a directory reached through directories only: a miss inside it stops at it. */
  #rooted(): boolean {
    const root = this.#root;
    const view = this.#view;
    if (root === null || view === null) return false;
    for (let path = root; ; path = dirnameNormalized(path)) {
      if (lstatOrNull(view, path)?.isDirectory !== true) return false;
      if (path === '/') break;
    }
    return this.#append(OP_ROOT, 0, root);
  }

  #walk(path: string): boolean {
    const view = this.#view as FsSync;
    const stat = lstatOrNull(view, path);
    if (stat === null) return true;
    if (!this.#put(path, stat)) return false;
    if (!stat.isDirectory) return true;
    for (const entry of view.readdirSync(path)) {
      if (!this.#walk(join(path, entry.name))) return false;
    }
    return true;
  }

  #put(path: string, stat = lstatOrNull(this.#view as FsSync, path)): boolean {
    if (stat === null) return this.#append(OP_DEL, 0, path);
    const kind = stat.isDirectory ? KIND_DIR : stat.isSymbolicLink ? KIND_LINK : KIND_FILE;
    const target = kind === KIND_LINK ? (this.#view as FsSync).readlinkSync(path) : '';
    return this.#append(OP_PUT, kind, path, JSON.stringify(stat), target);
  }

  #append(op: number, kind: number, path: string, stat = '', target = ''): boolean {
    const a = encoder.encode(path);
    const b = stat === '' ? EMPTY : encoder.encode(stat);
    const c = target === '' ? EMPTY : encoder.encode(target);
    const at = this.#head;
    const end = at + RECORD_BYTES + a.byteLength + b.byteLength + c.byteLength;
    if (end > this.#bytes.byteLength) return false;
    const data = this.#data;
    data.setUint8(at, op);
    data.setUint8(at + 1, kind);
    data.setUint32(at + 4, a.byteLength, true);
    data.setUint32(at + 8, b.byteLength, true);
    data.setUint32(at + 12, c.byteLength, true);
    this.#bytes.set(a, at + RECORD_BYTES);
    this.#bytes.set(b, at + RECORD_BYTES + a.byteLength);
    this.#bytes.set(c, at + RECORD_BYTES + a.byteLength + b.byteLength);
    this.#head = end;
    return true;
  }

  /**
   * Publish what one store call left at `paths` (and their parents) and under `trees`, then commit.
   * A tree holding the root republishes everything; a full log compacts the same way.
   */
  #refresh(paths: readonly string[], trees: readonly string[] = []): void {
    const root = this.#root;
    if (!this.#on || root === null) return;
    try {
      const puts = new Set<string>();
      const walks: string[] = [];
      const touch = (path: string) => {
        if (within(root, path)) puts.add(path);
        if (path !== root && within(root, dirnameNormalized(path)))
          puts.add(dirnameNormalized(path));
      };
      for (const raw of trees) {
        const path = normalized(raw);
        if (path === null) continue;
        if (within(path, root)) {
          this.#reset();
          return;
        }
        if (within(root, path)) walks.push(path);
        touch(path);
      }
      for (const raw of paths) {
        const path = normalized(raw);
        if (path !== null) touch(path);
      }
      // Ancestors first, each subtree once: a record never precedes its parent's.
      walks.sort((left, right) => left.length - right.length);
      const tops = walks.filter((path, i) => !walks.slice(0, i).some((top) => within(top, path)));
      let fits = true;
      for (const path of tops) fits &&= this.#append(OP_DEL, 0, path) && this.#walk(path);
      for (const path of [...puts].sort((left, right) => left.length - right.length)) {
        if (!tops.some((tree) => within(tree, path))) fits &&= this.#put(path);
      }
      if (fits) Atomics.store(this.#ctrl, HEAD, this.#head);
      else this.#reset();
    } catch {
      this.#root = null;
      this.#reset();
    }
  }

  /**
   * The topmost directory missing from this store above `path` (`self`: at it), which the call may
   * create: republished as a tree, so its records precede its children's, and one the view showed
   * as virtual (an overlay's) arrives with the children the view shows under it.
   */
  #created(path: string, self: boolean): string[] {
    const root = this.#root;
    const at = normalized(path);
    if (root === null || at === null) return [];
    let top: string | null = null;
    for (let dir = self ? at : dirnameNormalized(at); within(root, dir); ) {
      if (lstatOrNull(this.#inner, dir) !== null) break;
      top = dir;
      if (dir === root) break;
      dir = dirnameNormalized(dir);
    }
    return top === null ? [] : [top];
  }

  /** One store call, then what it left at `paths` (and parents) and under `trees` is published. */
  #after<T>(
    apply: () => T,
    paths: readonly string[],
    trees: readonly string[] = [],
    self = false,
  ): T {
    const created = this.#on ? paths.flatMap((path) => this.#created(path, self)) : [];
    try {
      return apply();
    } finally {
      this.#refresh(paths, [...trees, ...created]);
    }
  }

  existsSync(path: string): boolean {
    return this.#inner.existsSync(path);
  }
  readFileBytesSync(path: string): Uint8Array {
    return this.#inner.readFileBytesSync(path);
  }
  readFileRangeSync(path: string, position: number, length: number): Uint8Array {
    return this.#inner.readFileRangeSync(path, position, length);
  }
  readdirSync(path: string): readonly VfsDirent[] {
    return this.#inner.readdirSync(path);
  }
  statSync(path: string): FsStat {
    return this.#inner.statSync(path);
  }
  statSyncOrNull(path: string): FsStat | null {
    return this.#inner.statSyncOrNull(path);
  }
  lstatSync(path: string): FsStat {
    return this.#inner.lstatSync(path);
  }
  readlinkSync(path: string): string {
    return this.#inner.readlinkSync(path);
  }
  realpathSync(path: string): string {
    return this.#inner.realpathSync(path);
  }
  syncFile(path: string): Promise<void> | undefined {
    return this.#inner.syncFile(path);
  }

  writeFileSync(path: string, data: Uint8Array, mode?: number): void {
    this.#after(() => this.#inner.writeFileSync(path, data, mode), [path]);
  }
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    return this.#after(() => this.#inner.writeFileRangeSync(path, data, position), [path]);
  }
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.#after(() => this.#inner.mkdirSync(path, options), [path], [], true);
  }
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.#after(() => this.#inner.rmSync(path, options), [], [path]);
  }
  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.#after(() => this.#inner.utimes(path, atimeMs, mtimeMs), [path]);
  }
  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.#after(() => this.#inner.lutimesSync(path, atimeMs, mtimeMs), [path]);
  }
  chmodSync(path: string, mode: number): void {
    this.#after(() => this.#inner.chmodSync(path, mode), [path]);
  }
  copyFileSync(src: string, dst: string): void {
    this.#after(() => this.#inner.copyFileSync(src, dst), [dst]);
  }
  cpSync(src: string, dst: string, options?: { recursive?: boolean }): void {
    this.#after(() => this.#inner.cpSync(src, dst, options), [dst], [dst]);
  }
  renameSync(src: string, dst: string): void {
    this.#after(() => this.#inner.renameSync(src, dst), [], [src, dst]);
  }
  symlinkSync(target: string, path: string): void {
    this.#after(() => this.#inner.symlinkSync(target, path), [path]);
  }
}
