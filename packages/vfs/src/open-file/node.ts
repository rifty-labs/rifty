import { VfsError } from '../errors.ts';
import { type OpenFile, assertWriteRange } from '../fs-sync.ts';
import {
  type DirNode,
  type FileNode,
  type MemoryBackend,
  type MemoryStat,
  type Opened,
  statOf,
} from '../memory-backend.ts';
import { PERMISSION_BITS } from '../stat-metadata.ts';
import { VFS_P } from '../vfs-nodes.ts';

/**
 * A node of a memory store, open (ADR-0645): it keeps the node, so the file outlives its name. The node
 * is private: a guest that patches `Map` is handed the fd table's records (ADR-0626).
 */
export class OpenNode implements OpenFile {
  readonly ino: number;
  readonly #opened: Opened;
  readonly #backend: MemoryBackend | undefined;
  readonly #changing: (node: FileNode | DirNode) => void;

  /** `backend`: the store it is open in; absent, it has no name. `changing`: called before each change of the node. */
  constructor(
    opened: Opened,
    backend?: MemoryBackend,
    changing: (node: FileNode | DirNode) => void = () => {},
  ) {
    this.#opened = opened;
    this.#backend = backend;
    this.#changing = changing;
    this.ino = this.#node.metadata.ino;
  }

  get #node(): FileNode | DirNode {
    const { node } = this.#opened;
    if (node === undefined) throw new VFS_P.TypeError('the file is closed');
    return node;
  }

  #file(): FileNode {
    const node = this.#node;
    if (node.kind === 'dir') throw new VfsError('EISDIR', this.pathSync() ?? '');
    return node;
  }

  pathSync(): string | null {
    return this.#backend?.pathOf(this.#opened.node) ?? null;
  }

  readRangeSync(position: number, length: number): Uint8Array {
    return this.#file().range(position, length);
  }

  writeRangeSync(data: Uint8Array, position: number | null): number {
    assertWriteRange(position);
    const file = this.#file();
    this.#changing(file);
    return file.write(data, position, VFS_P.DateNow());
  }

  truncateSync(size: number): void {
    const file = this.#file();
    this.#changing(file);
    file.truncate(size, VFS_P.DateNow());
  }

  statSync(): MemoryStat {
    const stat = statOf(this.#node);
    return this.pathSync() === null ? { ...stat, nlink: 0 } : stat;
  }

  utimes(atimeMs: number, mtimeMs: number): void {
    const node = this.#node;
    this.#changing(node);
    node.atime = atimeMs;
    node.mtime = mtimeMs;
    node.metadata.ctime = VFS_P.DateNow();
  }

  chmodSync(mode: number): void {
    const node = this.#node;
    this.#changing(node);
    node.mode = mode & PERMISSION_BITS;
    node.metadata.ctime = VFS_P.DateNow();
  }

  /** Nothing persists it. */
  syncFile(): undefined {
    return undefined;
  }

  closeSync(): void {
    this.#backend?.close(this.#opened);
  }
}
