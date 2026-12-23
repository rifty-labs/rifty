/**
 * Owner side of the VFS mirror (ADR-0628): wraps the raw store, so every mutation of it passes
 * here; after each one (thrown or not) it reads what the call touched back from that store and
 * publishes it in one section before returning. Reads pass through. Only `root`'s subtree is
 * mirrored; nothing until {@link cover}. The mirror answers as the store, never as a view above it.
 */
import { VfsError } from '../errors.ts';
import type { FsSync } from '../fs-sync.ts';
import type { FlushOptions, PersistFailureReport } from '../opfs-sync-types.ts';
import { dirnameNormalized, normalizeAbsolute } from '../path.ts';
import type { FsStat } from '../stat-metadata.ts';
import type { VfsDirent } from '../types.ts';
import {
  type GrowableSharedArrayBuffer,
  KIND_DIR,
  KIND_FILE,
  KIND_LINK,
  mirrorBuffer,
  within,
} from './layout.ts';
import { MirrorWriter } from './writer.ts';

interface StoreExtras {
  flush?(options?: FlushOptions): Promise<PersistFailureReport | undefined>;
  fence?(): Promise<void>;
}

export interface MirrorLimits {
  readonly initialBytes?: number;
  readonly maxBytes?: number;
  /**
   * A buffer from {@link mirrorBuffer}, made before this store (the list Workers inherit is fixed
   * at owner start), possibly written by a publisher that has uncovered since; sizes then ignored.
   */
  readonly buffer?: SharedArrayBuffer;
  /** Runs retirement of removed subtrees off the call path (default: a macrotask). */
  readonly schedule?: (task: () => void) => void;
}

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
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const kindOf = (stat: FsStat) =>
  stat.isDirectory ? KIND_DIR : stat.isSymbolicLink ? KIND_LINK : KIND_FILE;

/** The store lists a name its `lstat` misses (an OPFS orphan): not a tree the index can hold. */
class Unfollowable extends Error {}

/** The publisher whose root is in each buffer: one writer per buffer object (not per clone of it). */
const covering = new WeakMap<SharedArrayBuffer, ShmMirrorPublisher>();

export class ShmMirrorPublisher implements FsSync {
  /** Handed to Workers only through the kernel's inheritance, never a guest-reachable value. */
  readonly buffer: SharedArrayBuffer;
  readonly flush?: (options?: FlushOptions) => Promise<PersistFailureReport | undefined>;
  readonly fence?: () => Promise<void>;
  readonly #inner: FsSync;
  readonly #writer: MirrorWriter;
  readonly #schedule: (task: () => void) => void;
  #root: string | null = null;
  #on = false;
  /** The directory the last walk ended in (calls run in one directory at a time). */
  #last: { dir: string; entry: number; epoch: number } | null = null;

  constructor(inner: FsSync & StoreExtras, limits: MirrorLimits = {}) {
    this.#inner = inner;
    this.#writer = new MirrorWriter(
      (limits.buffer as GrowableSharedArrayBuffer | undefined) ??
        mirrorBuffer(limits.initialBytes, limits.maxBytes),
    );
    this.buffer = this.#writer.buffer;
    this.#schedule = limits.schedule ?? ((task) => void setTimeout(task, 0));
    const { flush, fence } = inner;
    if (typeof flush === 'function') this.flush = (options) => flush.call(inner, options);
    if (typeof fence === 'function') this.fence = () => fence.call(inner);
  }

  /**
   * Mirror the store's subtree at `root`. Where the owner answers through a view that differs from
   * the store (an overlay), cover only a root under which it answers as this store: readers ask
   * the owner outside the root.
   */
  cover(root: string): void {
    const holder = covering.get(this.buffer);
    if (holder !== undefined && holder !== this)
      throw new Error('mirror buffer covered by another publisher: uncover that one first');
    const path = normalizeAbsolute(root);
    covering.set(this.buffer, this);
    this.#root = path;
    this.#reset();
  }

  /**
   * Readers ask the owner again from the next call on (project close, owner shutdown); the buffer
   * is free for another publisher (the next project's store).
   */
  uncover(): void {
    this.#root = null;
    if (covering.get(this.buffer) !== this) return;
    this.#reset();
    covering.delete(this.buffer);
  }

  /** Publish the subtree afresh: back on after the mirror turned off (a tree that did not fit). */
  resync(): void {
    if (this.#root !== null) this.#reset();
  }

  /** Live entries and bytes the buffer holds (bench and memory proofs). */
  get usage(): { readonly entries: number; readonly bytes: number } {
    return { entries: this.#writer.liveEntries, bytes: this.#writer.usedBytes };
  }

  /**
   * Off, then (with a root) the whole subtree published while readers ask the owner, then on.
   * Stays off when the buffer cannot hold it or the store cannot be followed.
   */
  #reset(): void {
    const writer = this.#writer;
    writer.begin();
    writer.setState(false);
    writer.commit();
    this.#on = false;
    const root = this.#root;
    if (root === null) return;
    const store = this.#inner;
    try {
      for (let path = root; ; path = dirnameNormalized(path)) {
        if (lstatOrNull(store, path)?.isDirectory !== true) return;
        if (path === '/') break;
      }
      writer.restart(root, store.lstatSync(root));
      for (const entry of store.readdirSync(root)) {
        this.#insertTree(writer.root, join(root, entry.name));
      }
      writer.begin();
      writer.setState(true);
      writer.commit();
      this.#on = true;
    } catch {
      // Off until the next cover or resync: the buffer is full, or the store cannot be followed.
    }
  }

  #insertTree(parent: number, path: string, known?: FsStat): void {
    const store = this.#inner;
    const stat = known ?? lstatOrNull(store, path);
    if (stat === null) throw new Unfollowable(path);
    const kind = kindOf(stat);
    const target = kind === KIND_LINK ? store.readlinkSync(path) : '';
    const entry = this.#writer.insert(parent, nameOf(path), kind, stat, target);
    if (kind !== KIND_DIR) return;
    for (const child of store.readdirSync(path)) this.#insertTree(entry, join(path, child.name));
  }

  #refresh(entry: number, path: string, known?: FsStat): void {
    const store = this.#inner;
    const stat = known ?? lstatOrNull(store, path);
    if (stat === null || kindOf(stat) !== this.#writer.kind(entry)) throw new Unfollowable(path);
    this.#writer.update(entry, stat, kindOf(stat) === KIND_LINK ? store.readlinkSync(path) : '');
  }

  /** Names of `path` below the root (`path` inside it). */
  #names(path: string): string[] {
    const root = this.#root as string;
    if (path === root) return [];
    return path.slice(root === '/' ? 1 : root.length + 1).split('/');
  }

  /** Deepest published entry on the way to `path` (its `names`) and how many names it consumed. */
  #walk(names: readonly string[], path?: string): { entry: number; depth: number; prefix: string } {
    const writer = this.#writer;
    const last = names.length - 1;
    const cached = this.#last;
    if (path !== undefined && last > 0 && cached?.epoch === writer.epoch) {
      const dir = path.slice(0, path.lastIndexOf('/'));
      if (cached.dir === dir) {
        const child = writer.child(cached.entry, names[last] as string);
        return child === 0
          ? { entry: cached.entry, depth: last, prefix: dir }
          : { entry: child, depth: names.length, prefix: path };
      }
    }
    let entry = writer.root;
    let prefix = this.#root as string;
    let depth = 0;
    for (; depth < names.length; depth++) {
      if (writer.kind(entry) !== KIND_DIR) break;
      if (path !== undefined && depth === last && last > 0) {
        this.#last = { dir: prefix, entry, epoch: writer.epoch };
      }
      const child = writer.child(entry, names[depth] as string);
      if (child === 0) break;
      entry = child;
      prefix = join(prefix, names[depth] as string);
    }
    return { entry, depth, prefix };
  }

  /**
   * Publish what the store now holds at `path` and its parent (the store restamps it on a write
   * to a child); `fresh`: its subtree read again too (a call that can change it: cp, rename onto).
   * A held entry keeps its children: no other call changes them, nor its kind (else: off).
   */
  #sync(path: string, fresh = false): void {
    const root = this.#root as string;
    if (!within(root, path)) return;
    const writer = this.#writer;
    const stat = lstatOrNull(this.#inner, path);
    const names = this.#names(path);
    const { entry, depth, prefix } = this.#walk(names, path);
    if (depth === names.length) {
      if (stat !== null && !fresh) {
        this.#refresh(entry, path, stat);
        if (entry !== writer.root) this.#refresh(writer.parent(entry), dirnameNormalized(path));
        return;
      }
      const parent = writer.parent(entry);
      writer.remove(entry);
      if (stat !== null) this.#insertTree(parent, path, stat);
      this.#refresh(parent, dirnameNormalized(path));
      return;
    }
    if (writer.kind(entry) !== KIND_DIR) {
      // Published as a file or link on the way: what changed is that entry.
      if (stat !== null) this.#sync(prefix, true);
      return;
    }
    // The missing names from `top` down were created by this call (`mkdir -p`, cp): one subtree,
    // also when the call threw short of `path`.
    const top = join(prefix, names[depth] as string);
    const created = top === path ? stat : lstatOrNull(this.#inner, top);
    if (created === null) return;
    this.#insertTree(entry, top, created);
    this.#refresh(entry, prefix);
  }

  /**
   * One store call, then `publish` in one section when it named a path under the root (none
   * outside it: readers stay local); a call on the root or above starts over, off or not (a root
   * covered before it exists comes on when created).
   */
  #after<T>(apply: () => T, touched: readonly string[], publish: () => void): T {
    const root = this.#root;
    if (root === null) return apply();
    const restart = touched.some((path) => within(path, root));
    if (!restart && (!this.#on || !touched.some((path) => within(root, path)))) return apply();
    try {
      return apply();
    } finally {
      if (restart) this.#reset();
      else this.#publish(publish);
    }
  }

  #publish(publish: () => void): void {
    const writer = this.#writer;
    writer.begin();
    try {
      publish();
    } catch {
      // A store this index cannot follow, or a full buffer: off until the next cover or resync.
      writer.setState(false);
      this.#on = false;
    } finally {
      writer.commit();
    }
    if (this.#on) writer.settle(this.#schedule);
  }

  #paths(paths: readonly string[], fresh = false): void {
    for (const raw of paths) {
      const path = normalized(raw);
      if (path !== null) this.#sync(path, fresh);
    }
  }

  #touch<T>(apply: () => T, raw: string, fresh = false): T {
    const path = normalized(raw);
    if (path === null) return this.#after(apply, [], () => {});
    return this.#after(apply, [path], () => this.#sync(path, fresh));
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
    this.#touch(() => this.#inner.writeFileSync(path, data, mode), path);
  }
  writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    return this.#touch(() => this.#inner.writeFileRangeSync(path, data, position), path);
  }
  mkdirSync(path: string, options: { recursive?: boolean; mode?: number }): void {
    this.#touch(() => this.#inner.mkdirSync(path, options), path);
  }
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    this.#touch(() => this.#inner.rmSync(path, options), path);
  }
  utimes(path: string, atimeMs: number, mtimeMs: number): void {
    this.#touch(() => this.#inner.utimes(path, atimeMs, mtimeMs), path);
  }
  lutimesSync(path: string, atimeMs: number, mtimeMs: number): void {
    this.#touch(() => this.#inner.lutimesSync(path, atimeMs, mtimeMs), path);
  }
  chmodSync(path: string, mode: number): void {
    this.#touch(() => this.#inner.chmodSync(path, mode), path);
  }
  copyFileSync(src: string, dst: string): void {
    this.#touch(() => this.#inner.copyFileSync(src, dst), dst);
  }
  cpSync(src: string, dst: string, options?: { recursive?: boolean }): void {
    this.#touch(() => this.#inner.cpSync(src, dst, options), dst, true);
  }
  symlinkSync(target: string, path: string): void {
    this.#touch(() => this.#inner.symlinkSync(target, path), path);
  }

  /**
   * A directory keeps its subtree when the store holds the node `src` held (`metadata.ino`) at
   * `dst`: the entry moves in O(1). Anything else republishes both names.
   */
  renameSync(src: string, dst: string): void {
    const from = normalized(src);
    const to = normalized(dst);
    let before: FsStat | null = null;
    try {
      if (this.#on && from !== null && within(this.#root as string, from))
        before = lstatOrNull(this.#inner, from);
    } catch {
      // The store's own error is the call's to report: no shortcut, both names read back.
    }
    this.#after(
      () => this.#inner.renameSync(src, dst),
      [from, to].filter((path): path is string => path !== null),
      () => {
        if (from === null || to === null) return this.#paths([src, dst], true);
        if (!this.#move(from, to, before)) {
          this.#sync(from);
          this.#sync(to, true);
        }
      },
    );
  }

  #move(from: string, to: string, before: FsStat | null): boolean {
    const root = this.#root as string;
    if (before === null || from === to || !within(root, to)) return false;
    const store = this.#inner;
    const after = lstatOrNull(store, to);
    const ino = before.metadata?.ino;
    if (ino === undefined || after?.metadata?.ino !== ino || kindOf(after) !== kindOf(before))
      return false;
    const writer = this.#writer;
    const source = this.#walk(this.#names(from));
    const target = this.#walk(this.#names(dirnameNormalized(to)));
    const toNames = this.#names(to);
    if (
      source.depth !== this.#names(from).length ||
      target.depth !== toNames.length - 1 ||
      writer.kind(target.entry) !== KIND_DIR ||
      writer.kind(source.entry) !== kindOf(after)
    )
      return false;
    // What it replaced (a file, an empty directory) leaves with the call.
    const replaced = writer.child(target.entry, nameOf(to));
    if (replaced !== 0) writer.remove(replaced);
    const oldParent = writer.parent(source.entry);
    writer.move(source.entry, target.entry, nameOf(to));
    this.#refresh(source.entry, to);
    this.#refresh(oldParent, dirnameNormalized(from));
    this.#refresh(target.entry, dirnameNormalized(to));
    return true;
  }
}
