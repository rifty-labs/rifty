/**
 * Owner side of the VFS mirror (ADR-0628): wraps the raw store, so every mutation of it passes
 * here; after each one (thrown or not) it reads what the call touched back through `view` — the
 * very FsSync the owner's `fs.*` RPC handlers answer from — and publishes it in one section before
 * returning. Reads pass through. Only `root`'s subtree is mirrored; nothing until {@link cover}.
 */
import { VfsError } from '../errors.ts';
import type { FsSync } from '../fs-sync.ts';
import type { FlushOptions, PersistFailureReport } from '../opfs-sync-types.ts';
import { dirnameNormalized, normalizeAbsolute } from '../path.ts';
import type { FsStat } from '../stat-metadata.ts';
import type { VfsDirent } from '../types.ts';
import { KIND_DIR, KIND_FILE, KIND_LINK, within } from './layout.ts';
import { MirrorWriter } from './writer.ts';

interface StoreExtras {
  flush?(options?: FlushOptions): Promise<PersistFailureReport | undefined>;
  fence?(): Promise<void>;
}

export interface MirrorLimits {
  readonly initialBytes?: number;
  readonly maxBytes?: number;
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

/** The view lists a name its `lstat` misses: not a tree the index can hold. */
class Unfollowable extends Error {}

export class ShmMirrorPublisher implements FsSync {
  /** Handed to Workers only through the kernel's inheritance, never a guest-reachable value. */
  readonly buffer: SharedArrayBuffer;
  readonly flush?: (options?: FlushOptions) => Promise<PersistFailureReport | undefined>;
  readonly fence?: () => Promise<void>;
  readonly #inner: FsSync;
  readonly #writer: MirrorWriter;
  readonly #schedule: (task: () => void) => void;
  #root: string | null = null;
  #view: FsSync | null = null;
  #on = false;
  /** A read-back through the view is running; a call through here meanwhile goes unpublished. */
  #busy = false;
  #stale = false;
  /** The directory the last walk ended in (calls run in one directory at a time). */
  #last: { dir: string; entry: number; epoch: number } | null = null;

  constructor(inner: FsSync & StoreExtras, limits: MirrorLimits = {}) {
    this.#inner = inner;
    this.#writer = new MirrorWriter(limits.initialBytes, limits.maxBytes);
    this.buffer = this.#writer.buffer;
    this.#schedule = limits.schedule ?? ((task) => void setTimeout(task, 0));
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

  /** Live entries and bytes the buffer holds (bench and memory proofs). */
  get usage(): { readonly entries: number; readonly bytes: number } {
    return { entries: this.#writer.liveEntries, bytes: this.#writer.usedBytes };
  }

  /**
   * Off, then (with a root) the whole subtree published while readers ask the owner, then on.
   * Stays off when the buffer cannot hold it or the view cannot be followed.
   */
  #reset(): void {
    const writer = this.#writer;
    writer.begin();
    writer.setState(false);
    writer.commit();
    this.#on = false;
    const root = this.#root;
    const view = this.#view;
    if (root === null || view === null) return;
    this.#busy = true;
    this.#stale = false;
    try {
      for (let path = root; ; path = dirnameNormalized(path)) {
        if (lstatOrNull(view, path)?.isDirectory !== true) return;
        if (path === '/') break;
      }
      writer.restart(root, view.lstatSync(root));
      for (const entry of view.readdirSync(root)) {
        this.#insertTree(writer.root, join(root, entry.name));
      }
      // The view wrote through here while read back: what it wrote may sit in a walked directory.
      if (this.#stale) return;
      writer.begin();
      writer.setState(true);
      writer.commit();
      this.#on = true;
    } catch {
      // Off until the next cover or resync: the buffer is full, or the view cannot be followed.
    } finally {
      this.#busy = false;
    }
  }

  #insertTree(parent: number, path: string, known?: FsStat): void {
    const view = this.#view as FsSync;
    const stat = known ?? lstatOrNull(view, path);
    if (stat === null) throw new Unfollowable(path);
    const kind = kindOf(stat);
    const target = kind === KIND_LINK ? view.readlinkSync(path) : '';
    const entry = this.#writer.insert(parent, nameOf(path), kind, stat, target);
    if (kind !== KIND_DIR) return;
    for (const child of view.readdirSync(path)) this.#insertTree(entry, join(path, child.name));
  }

  #refresh(entry: number, path: string, known?: FsStat): void {
    const view = this.#view as FsSync;
    const stat = known ?? lstatOrNull(view, path);
    if (stat === null || kindOf(stat) !== this.#writer.kind(entry)) throw new Unfollowable(path);
    this.#writer.update(entry, stat, kindOf(stat) === KIND_LINK ? view.readlinkSync(path) : '');
  }

  /**
   * Directory `entry` (at `dir`: a parent the store restamps on any write to a child) as the view
   * now answers it; with `up` every published directory above it too, up to the root (a call that
   * creates each missing ancestor: an entry the index held as a view's may now be the store's).
   */
  #refreshDirs(entry: number, dir: string, up: boolean): void {
    const writer = this.#writer;
    for (let at = entry, path = dir; ; at = writer.parent(at), path = dirnameNormalized(path)) {
      this.#refresh(at, path);
      if (!up || at === writer.root) return;
    }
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
   * Publish what the view now shows at `path` (`fresh`: its subtree too; `up`: the call may have
   * created any ancestor, so every published one is read again).
   */
  #sync(path: string, fresh = false, up = false): void {
    const root = this.#root as string;
    if (!within(root, path)) return;
    const writer = this.#writer;
    const view = this.#view as FsSync;
    const stat = lstatOrNull(view, path);
    const names = this.#names(path);
    const { entry, depth, prefix } = this.#walk(names, path);
    if (depth === names.length) {
      if (stat !== null && !fresh && kindOf(stat) === writer.kind(entry)) {
        this.#refresh(entry, path, stat);
        if (entry !== writer.root)
          this.#refreshDirs(writer.parent(entry), dirnameNormalized(path), up);
        return;
      }
      const parent = writer.parent(entry);
      writer.remove(entry);
      if (stat !== null) this.#insertTree(parent, path, stat);
      this.#refreshDirs(parent, dirnameNormalized(path), up);
      return;
    }
    if (writer.kind(entry) !== KIND_DIR) {
      // Published as a file or link on the way: what changed is that entry.
      if (stat !== null) this.#sync(prefix, true, up);
      return;
    }
    const top = join(prefix, names[depth] as string);
    // A name the view does not show stays unpublished, and so does one the root's listing omits
    // while its lstat shows it (an overlay's virtual parent: readers ask the owner below it). The
    // store may still have restamped the directory above it.
    if (
      stat === null ||
      (entry === writer.root && !view.readdirSync(root).some((e) => e.name === nameOf(top)))
    ) {
      this.#refreshDirs(entry, prefix, up);
      return;
    }
    this.#insertTree(entry, top, top === path ? stat : undefined);
    this.#refreshDirs(entry, prefix, up);
  }

  /** One store call, then `publish` in one section; a call on the root or above starts over. */
  #after<T>(apply: () => T, touched: readonly string[], publish: () => void): T {
    if (this.#busy) {
      // The view writes while read back: the read-back under way cannot publish it.
      this.#stale = true;
      return apply();
    }
    if (!this.#on) return apply();
    try {
      return apply();
    } finally {
      const root = this.#root as string;
      if (touched.some((path) => within(path, root))) this.#reset();
      else this.#publish(publish);
    }
  }

  #publish(publish: () => void): void {
    const writer = this.#writer;
    writer.begin();
    this.#busy = true;
    this.#stale = false;
    try {
      publish();
      if (this.#stale) throw new Unfollowable('written while read back');
    } catch {
      // A view this index cannot follow, or a full buffer: off until the next cover or resync.
      writer.setState(false);
      this.#on = false;
    } finally {
      this.#busy = false;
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

  #touch<T>(apply: () => T, raw: string, fresh = false, up = false): T {
    const path = normalized(raw);
    if (path === null) return this.#after(apply, [], () => {});
    return this.#after(apply, [path], () => this.#sync(path, fresh, up));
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
    // Recursive: creates each missing ancestor.
    this.#touch(
      () => this.#inner.mkdirSync(path, options),
      path,
      false,
      options.recursive === true,
    );
  }
  rmSync(path: string, options: { recursive?: boolean; force?: boolean }): void {
    // What the view still shows there (an image's directory) is read back whole.
    this.#touch(() => this.#inner.rmSync(path, options), path, true);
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
    // A directory copy creates `dst` as `mkdir -p` does (every store), each missing ancestor too.
    this.#touch(
      () => this.#inner.cpSync(src, dst, options),
      dst,
      true,
      options?.recursive === true,
    );
  }
  symlinkSync(target: string, path: string): void {
    this.#touch(() => this.#inner.symlinkSync(target, path), path);
  }

  /**
   * The entry moves in O(1), subtree and all, when the view showed nothing at `dst` before the call
   * and shows the same node (`metadata.ino`) there after it, nothing at `src`. Anything else
   * republishes both names whole.
   */
  renameSync(src: string, dst: string): void {
    const from = normalized(src);
    const to = normalized(dst);
    // Only for the O(1) move: a view that refuses a path must not stop the rename itself.
    let before: FsStat | null = null;
    const root = this.#root as string;
    if (this.#on && from !== null && to !== null && within(root, from) && within(root, to)) {
      try {
        const view = this.#view as FsSync;
        if (lstatOrNull(view, to) === null) before = lstatOrNull(view, from);
      } catch {
        before = null;
      }
    }
    this.#after(
      () => this.#inner.renameSync(src, dst),
      [from, to].filter((path): path is string => path !== null),
      () => {
        if (from === null || to === null) return this.#paths([src, dst], true);
        if (!this.#move(from, to, before)) {
          this.#sync(from, true);
          this.#sync(to, true);
        }
      },
    );
  }

  /** `before`: the view's node at `from` when it showed nothing at `to`, else null. */
  #move(from: string, to: string, before: FsStat | null): boolean {
    if (before === null || from === to) return false;
    const view = this.#view as FsSync;
    const after = lstatOrNull(view, to);
    const ino = before.metadata?.ino;
    if (
      ino === undefined ||
      after?.metadata?.ino !== ino ||
      kindOf(after) !== kindOf(before) ||
      lstatOrNull(view, from) !== null
    )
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
    const oldParent = writer.parent(source.entry);
    writer.move(source.entry, target.entry, nameOf(to));
    this.#refresh(source.entry, to);
    this.#refreshDirs(oldParent, dirnameNormalized(from), false);
    this.#refreshDirs(target.entry, dirnameNormalized(to), false);
    return true;
  }
}
