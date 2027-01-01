/**
 * Owner side of the VFS mirror (ADR-0628): publishes the store's subtree at `root` whole, at
 * {@link ShmMirrorPublisher.cover} and {@link ShmMirrorPublisher.resync}; it never follows a
 * mutation. Answers under the root equal the store's as of the last cover or resync: a store that
 * changes after that is the caller's error (2a's npm image has no writer after mount).
 */
import { VfsError } from '../errors.ts';
import type { FsSync } from '../fs-sync.ts';
import { dirnameNormalized, normalizeAbsolute } from '../path.ts';
import type { FsStat } from '../stat-metadata.ts';
import {
  type GrowableSharedArrayBuffer,
  KIND_DIR,
  KIND_FILE,
  KIND_LINK,
  mirrorBuffer,
} from './layout.ts';
import { MirrorWriter } from './writer.ts';

/** What a snapshot reads from the store. */
export type MirroredStore = Pick<
  FsSync,
  'lstatSync' | 'readdirSync' | 'readlinkSync' | 'readFileBytesSync'
>;

export interface MirrorLimits {
  /**
   * A buffer from {@link mirrorBuffer}, made before this store (the list Workers inherit is fixed
   * at owner start), possibly written by a publisher that has uncovered since. Default: a new one.
   */
  readonly buffer?: SharedArrayBuffer;
}

/** A path the store has not (ENOENT), or reaches only past a file or a link. */
function lstatOrNull(store: MirroredStore, path: string): FsStat | null {
  try {
    return store.lstatSync(path);
  } catch (error) {
    if (
      error instanceof VfsError &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELINK')
    )
      return null;
    throw error;
  }
}

const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
const kindOf = (stat: FsStat) =>
  stat.isDirectory ? KIND_DIR : stat.isSymbolicLink ? KIND_LINK : KIND_FILE;

/** The store lists a name its `lstat` misses (an OPFS orphan): not a tree the index can hold. */
class Unfollowable extends Error {}

/** The publisher whose root is in each buffer: one writer per buffer object (not per clone of it). */
const covering = new WeakMap<SharedArrayBuffer, ShmMirrorPublisher>();

export class ShmMirrorPublisher {
  /** Handed to Workers only through the kernel's inheritance, never a guest-reachable value. */
  readonly buffer: SharedArrayBuffer;
  readonly #store: MirroredStore;
  readonly #writer: MirrorWriter;
  #root: string | null = null;

  constructor(store: MirroredStore, limits: MirrorLimits = {}) {
    this.#store = store;
    this.#writer = new MirrorWriter(
      (limits.buffer as GrowableSharedArrayBuffer | undefined) ?? mirrorBuffer(),
    );
    this.buffer = this.#writer.buffer;
  }

  /**
   * Mirror the store's subtree at `root` as it is now. Where the owner answers through a view that
   * differs from the store (an overlay), cover only a root under which it answers as this store:
   * readers ask the owner outside the root.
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

  /** Publish the subtree afresh (the store as it is now). */
  resync(): void {
    if (this.#root !== null) this.#reset();
  }

  /** Live entries and bytes the buffer holds (bench and memory proofs). */
  get usage(): { readonly entries: number; readonly bytes: number } {
    return { entries: this.#writer.liveEntries, bytes: this.#writer.usedBytes };
  }

  /**
   * Off, then (with a root) the whole subtree published while readers ask the owner, then on.
   * Stays off when the root is not a directory reached through directories, the buffer cannot hold
   * the tree, or the store cannot be followed.
   */
  #reset(): void {
    const writer = this.#writer;
    writer.setState(false);
    const root = this.#root;
    if (root === null) return;
    const store = this.#store;
    try {
      const stat = lstatOrNull(store, root);
      if (stat?.isDirectory !== true) return;
      for (let path = root; path !== '/'; ) {
        path = dirnameNormalized(path);
        if (lstatOrNull(store, path)?.isDirectory !== true) return;
      }
      writer.restart(root, stat);
      this.#insertChildren(writer.root, root);
      writer.setState(true);
    } catch {
      // Off until the next cover or resync: the buffer is full, or the store cannot be followed.
    }
  }

  #insertChildren(entry: number, dir: string): void {
    const store = this.#store;
    for (const child of store.readdirSync(dir)) {
      const path = join(dir, child.name);
      const stat = lstatOrNull(store, path);
      if (stat === null) throw new Unfollowable(path);
      const kind = kindOf(stat);
      const target = kind === KIND_LINK ? store.readlinkSync(path) : '';
      const inserted = this.#writer.insert(entry, child.name, kind, stat, target);
      if (kind === KIND_FILE) this.#writer.setBytes(inserted, store.readFileBytesSync(path));
      if (kind === KIND_DIR) this.#insertChildren(inserted, path);
    }
  }
}
