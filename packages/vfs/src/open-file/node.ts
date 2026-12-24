import { VfsError } from '../errors.ts';
import { type OpenFile, assertWriteRange } from '../fs-sync.ts';
import {
  type DirNode,
  type FileNode,
  type MemoryStat,
  safeNow,
  statOf,
} from '../memory-backend.ts';
import { PERMISSION_BITS } from '../stat-metadata.ts';

/**
 * A node of a memory store, open (ADR-0645): it keeps the node, so the file outlives its name. The node
 * is private: a guest that patches `Map` is handed the fd table's records (ADR-0626).
 */
export class OpenNode implements OpenFile {
  readonly ino: number;
  readonly #node: FileNode | DirNode;
  readonly #changing: () => void;
  #closed: (() => void) | undefined;

  /**
   * `pathSync`: the node's path in its store. `closed`: called once, at the close. `changing`: before
   * each change of the node.
   */
  constructor(
    node: FileNode | DirNode,
    readonly pathSync: () => string | null,
    closed?: () => void,
    changing: () => void = () => {},
  ) {
    this.#node = node;
    this.#changing = changing;
    this.#closed = closed;
    this.ino = node.metadata.ino;
  }

  #file(): FileNode {
    if (this.#node.kind === 'dir') throw new VfsError('EISDIR', this.pathSync() ?? '');
    return this.#node;
  }

  readRangeSync(position: number, length: number): Uint8Array {
    return this.#file().range(position, length);
  }

  writeRangeSync(data: Uint8Array, position: number | null): number {
    assertWriteRange(position);
    const file = this.#file();
    this.#changing();
    return file.write(data, position, safeNow());
  }

  truncateSync(size: number): void {
    const file = this.#file();
    this.#changing();
    file.truncate(size, safeNow());
  }

  statSync(): MemoryStat {
    const stat = statOf(this.#node);
    return this.pathSync() === null ? { ...stat, nlink: 0 } : stat;
  }

  utimes(atimeMs: number, mtimeMs: number): void {
    this.#changing();
    this.#node.atime = atimeMs;
    this.#node.mtime = mtimeMs;
    this.#node.metadata.ctime = safeNow();
  }

  chmodSync(mode: number): void {
    this.#changing();
    this.#node.mode = mode & PERMISSION_BITS;
    this.#node.metadata.ctime = safeNow();
  }

  /** Nothing persists it. */
  syncFile(): undefined {
    return undefined;
  }

  closeSync(): void {
    this.#closed?.();
    this.#closed = undefined;
  }
}
