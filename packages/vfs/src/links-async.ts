import { VfsError } from './errors.ts';
import { type LinkResolvingFsSync, isLink, isMiss, newWalk, socketEntry } from './links.ts';
import { absoluteWalkPath, normalizeAbsolute } from './path.ts';
import { LINK_HOPS } from './stat-metadata.ts';
import type { Vfs, VfsDirent, VfsStat } from './types.ts';

/** A realm's async {@link Vfs}, resolved through its sync view's links (ADR-0596). */
export class LinkResolvingVfs implements Vfs {
  constructor(
    readonly store: Vfs,
    private readonly links: LinkResolvingFsSync,
  ) {}

  /** As the sync view's walk: the store names the link it met (the final one only where the call
   * follows it), that link alone is replaced, `..` physical. */
  async #at<T>(
    path: string,
    call: (path: string) => Promise<T>,
    onLink?: (link: string) => void,
  ): Promise<T> {
    const walk = newWalk();
    let at = this.links.physical(path, walk);
    for (;;) {
      try {
        return await call(at);
      } catch (error) {
        if (!isLink(error)) throw error;
        if (walk.hops >= LINK_HOPS) throw new VfsError('ELOOP', path);
        onLink?.(error.path);
        const p = normalizeAbsolute(at);
        if (p !== error.path && !p.startsWith(`${error.path}/`)) throw error;
        at = this.links.followed(p, error.path, walk);
      }
    }
  }
  readFile(path: string): Promise<Uint8Array> {
    return this.#at(path, (p) => this.store.readFile(p));
  }
  readFileText(path: string, encoding?: 'utf8'): Promise<string> {
    return this.#at(path, (p) => this.store.readFileText(p, encoding));
  }
  writeFile(path: string, data: Uint8Array | string): Promise<void> {
    return this.#at(path, (p) => this.store.writeFile(p, data));
  }
  readdir(path: string): Promise<readonly VfsDirent[]> {
    return this.#at(path, (p) => this.store.readdir(p));
  }
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    return this.#at(
      path,
      (p) => this.store.mkdir(p, options),
      options?.recursive ? this.links.danglingStop(path) : undefined,
    );
  }
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    return this.#at(path, (p) => this.store.rm(p, options));
  }
  async symlink(target: string, path: string): Promise<void> {
    return this.#at(absoluteWalkPath(path), (p) => this.store.symlink(target, p));
  }
  async readlink(path: string): Promise<string> {
    return this.#at(absoluteWalkPath(path), (p) => this.store.readlink(p));
  }
  stat(path: string): Promise<VfsStat> {
    return this.#at(path, (p) => this.store.stat(p)).catch((error: unknown) => {
      const entry = socketEntry(error);
      if (entry === null) throw error;
      const { isFile, isDirectory, size = 0, mtime = 0, mode } = this.links.lstatSync(entry);
      return { isFile, isDirectory, size, mtime, mode };
    });
  }
  exists(path: string): Promise<boolean> {
    return this.#at(path, (p) => this.store.exists(p)).catch((error: unknown) => {
      if (isMiss(error)) return false;
      if (socketEntry(error) !== null) return true;
      throw error;
    });
  }
  utimes(path: string, atimeMs: number, mtimeMs: number): Promise<void> {
    return this.#at(path, (p) => this.store.utimes(p, atimeMs, mtimeMs));
  }
  chmod(path: string, mode: number): Promise<void> {
    return this.#at(path, (p) => this.store.chmod(p, mode));
  }
  openReadable(
    path: string,
    opts?: { chunkSize?: number; start?: number; end?: number },
  ): Promise<ReadableStream<Uint8Array>> {
    return this.#at(path, (p) => this.store.openReadable(p, opts));
  }
}
