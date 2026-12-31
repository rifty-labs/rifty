/// <reference lib="webworker" />
/**
 * Drain-scoped OPFS dir-handle cache (ADR-0358). Keys are normalized dir
 * paths; values are in-flight/settled `getDirectoryHandle` promises so
 * concurrent lanes share one resolution per dir. Rejected resolutions evict
 * themselves. `clear()` bumps the generation: a walk started before the clear
 * neither reads nor re-inserts afterwards — a cached handle never survives a
 * structural op or the drain that warmed it.
 */
export class DrainDirHandleCache {
  private generation = 0;
  private readonly handles = new Map<string, Promise<FileSystemDirectoryHandle>>();

  clear(): void {
    this.generation += 1;
    this.handles.clear();
  }

  /** Walks `parts` from `root`, caching every chain node. `create(index)`
   * mirrors the caller's per-segment `{ create }` option. `reuse: false`
   * still POPULATES the cache but never consumes it: a create-chain walk
   * (mkdir / rename dir-create) must hit the LIVE tree exactly like main's
   * fresh resolution — a cached handle a foreign realm detached would
   * silently re-create the subtree in the dead node (row-f differential). */
  async resolveDir(
    root: FileSystemDirectoryHandle,
    parts: readonly string[],
    create: (index: number) => boolean,
    reuse = true,
  ): Promise<FileSystemDirectoryHandle> {
    const generation = this.generation;
    let dir = root;
    let prefix = '';
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index] as string;
      prefix = `${prefix}/${part}`;
      dir = await this.step(dir, part, prefix, create(index), generation, reuse);
    }
    return dir;
  }

  /** Returns the raw handle promise synchronously — no async-adoption hop —
   * so a fresh resolution keeps the pre-cache microtask timing. */
  private step(
    parent: FileSystemDirectoryHandle,
    name: string,
    path: string,
    create: boolean,
    generation: number,
    reuse: boolean,
  ): Promise<FileSystemDirectoryHandle> {
    if (reuse && generation === this.generation) {
      const cached = this.handles.get(path);
      if (cached) {
        if (!create) return cached;
        // Cached non-creating resolution may have failed; retry creating.
        return cached.catch(() => this.freshStep(parent, name, path, true, generation));
      }
    }
    return this.freshStep(parent, name, path, create, generation);
  }

  private freshStep(
    parent: FileSystemDirectoryHandle,
    name: string,
    path: string,
    create: boolean,
    generation: number,
  ): Promise<FileSystemDirectoryHandle> {
    const fresh = parent.getDirectoryHandle(name, { create });
    if (generation === this.generation) {
      this.handles.set(path, fresh);
      void fresh.catch(() => {
        if (this.handles.get(path) === fresh) this.handles.delete(path);
      });
    }
    return fresh;
  }
}
