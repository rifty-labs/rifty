import { VfsError } from '../errors.ts';
import { type OpenFile, assertWriteRange } from '../fs-sync.ts';
import { type DirNode, type FileNode, type MemoryStat, statOf } from '../memory-backend.ts';
import { PERMISSION_BITS } from '../stat-metadata.ts';

/** A node of a memory store, open (ADR-0645): it keeps the node, so the file outlives its name. */
export class OpenNode implements OpenFile {
  readonly ino: number;

  /** `pathSync`: the node's path in its store. `changing`: called before each change of the node. */
  constructor(
    private readonly node: FileNode | DirNode,
    readonly pathSync: () => string | null,
    private readonly changing: () => void = () => {},
  ) {
    this.ino = node.metadata.ino;
  }

  #file(): FileNode {
    if (this.node.kind === 'dir') throw new VfsError('EISDIR', this.pathSync() ?? '');
    return this.node;
  }

  readRangeSync(position: number, length: number): Uint8Array {
    return this.#file().range(position, length);
  }

  writeRangeSync(data: Uint8Array, position: number | null): number {
    assertWriteRange(position);
    const file = this.#file();
    this.changing();
    return file.write(data, position);
  }

  truncateSync(size: number): void {
    const file = this.#file();
    this.changing();
    file.truncate(size);
  }

  statSync(): MemoryStat {
    const stat = statOf(this.node);
    return this.pathSync() === null ? { ...stat, nlink: 0 } : stat;
  }

  utimes(atimeMs: number, mtimeMs: number): void {
    this.changing();
    this.node.atime = atimeMs;
    this.node.mtime = mtimeMs;
    this.node.metadata.ctime = Date.now();
  }

  chmodSync(mode: number): void {
    this.changing();
    this.node.mode = mode & PERMISSION_BITS;
    this.node.metadata.ctime = Date.now();
  }

  /** Nothing persists it. */
  syncFile(): undefined {
    return undefined;
  }

  closeSync(): void {}
}
