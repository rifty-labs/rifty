import { VfsError } from './errors.ts';
import { type OpfsErrorContext, mapOpfsError } from './opfs-errors.ts';
import { OpfsReplicaStore } from './opfs-replica-store.ts';
import type { ReplicaAdmissionEvent } from './opfs-replica-types.ts';
import type { OpfsLayoutIssue } from './opfs-replica-types.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import { chunkedFileStream } from './opfs.ts';
import { assertLinkTarget, normalizeAbsolute } from './path.ts';
import type { Vfs, VfsDirent, VfsStat } from './types.ts';

class ReplicaVfs implements Vfs {
  constructor(
    private readonly store: OpfsReplicaStore,
    private readonly sync: () => OpfsFsSync,
  ) {}

  private async native<T>(
    path: string,
    context: OpfsErrorContext,
    action: () => Promise<T>,
  ): Promise<T> {
    try {
      return await action();
    } catch (error) {
      throw error instanceof VfsError ? error : mapOpfsError(error, path, context);
    }
  }

  /** Pending writes that can change the answer reach the store first: bounded, never rejects.
   * Nothing pending → the store read starts in the call's turn, as on main (a `closeAll()` right
   * after still lets it finish). */
  private async read<T>(
    path: string,
    context: OpfsErrorContext,
    action: () => Promise<T>,
    children = false,
  ): Promise<T> {
    const barrier = this.sync().readBarrier(path, children);
    if (barrier) await barrier;
    return this.native(path, context, action);
  }

  async readFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
    const normalized = normalizeAbsolute(path);
    return this.read(normalized, 'file', () => this.store.readFile(normalized));
  }

  async readFileText(path: string, _encoding: 'utf8' = 'utf8'): Promise<string> {
    return new TextDecoder().decode(await this.readFile(path));
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const normalized = normalizeAbsolute(path);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    return this.native(normalized, 'file', () =>
      this.sync().persistMutation(() => this.sync().writeFileSync(normalized, bytes)),
    );
  }

  async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
    const normalized = normalizeAbsolute(path);
    return this.native(normalized, 'dir', () =>
      this.sync().persistMutation(() => this.sync().mkdirSync(normalized, options)),
    );
  }

  async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
    const normalized = normalizeAbsolute(path);
    return this.native(normalized, 'file', () =>
      this.sync().persistMutation(() => this.sync().rmSync(normalized, options)),
    );
  }

  async utimes(path: string, atimeMs: number, mtimeMs: number): Promise<void> {
    const normalized = normalizeAbsolute(path);
    return this.native(normalized, 'file', () =>
      this.sync().persistMutation(() => this.sync().utimes(normalized, atimeMs, mtimeMs)),
    );
  }

  async symlink(target: string, path: string): Promise<void> {
    const normalized = normalizeAbsolute(path);
    assertLinkTarget(target, normalized);
    return this.native(normalized, 'file', () =>
      this.sync().persistMutation(() => this.sync().symlinkSync(target, normalized)),
    );
  }

  async readlink(path: string): Promise<string> {
    const normalized = normalizeAbsolute(path);
    return this.read(normalized, 'file', () => this.store.readlink(normalized));
  }

  async chmod(path: string, mode: number): Promise<void> {
    const normalized = normalizeAbsolute(path);
    return this.native(normalized, 'file', () =>
      this.sync().persistMutation(() => this.sync().chmodSync(normalized, mode)),
    );
  }

  /** A pending direct child changes only a directory's mtime (its size stays 0), which its commit
   * takes from the live tree: answered from there, so `stat` waits for no child (ADR-0643 §7). Both
   * are taken at the call — the child's commit may land while the store read is out. */
  async stat(path: string): Promise<VfsStat> {
    const normalized = normalizeAbsolute(path);
    const sync = this.sync();
    const barrier = sync.readBarrier(normalized, false);
    const live =
      barrier === undefined && sync.hasPendingInside(normalized)
        ? sync.statSyncOrNull(normalized)?.mtime
        : undefined;
    if (barrier) await barrier;
    const stat = await this.native(normalized, 'file', () => this.store.stat(normalized));
    return stat.isDirectory && live !== undefined ? { ...stat, mtime: live } : stat;
  }

  async readdir(path: string): Promise<readonly VfsDirent[]> {
    const normalized = normalizeAbsolute(path);
    return this.read(normalized, 'dir', () => this.store.readdir(normalized), true);
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.stat(path);
      return true;
    } catch (error) {
      if (error instanceof VfsError && error.code === 'ENOENT') return false;
      throw error;
    }
  }

  async openReadable(
    path: string,
    options?: { chunkSize?: number; start?: number; end?: number },
  ): Promise<ReadableStream<Uint8Array>> {
    return chunkedFileStream(new Blob([await this.readFile(path)]), options);
  }
}

export async function createReplicaPair(
  root: FileSystemDirectoryHandle,
  options: {
    readonly ioReportTimeoutMs?: number;
    readonly onAdmission?: (event: ReplicaAdmissionEvent) => void;
    readonly dirs?: readonly string[];
  },
): Promise<{
  readonly vfs: Vfs;
  readonly fsSync: OpfsFsSync;
  readonly layoutIssue?: OpfsLayoutIssue;
}> {
  const { store, images } = await OpfsReplicaStore.open(
    root,
    options.ioReportTimeoutMs,
    options.onAdmission,
  );
  const now = Date.now();
  // Not written: the first mutation of a tree with nothing restored saves the whole of it, and until
  // then old or damaged bytes stay.
  const fresh = (options.dirs ?? []).map(
    (path) => ({ kind: 'dir', path, atime: now, mtime: now, mode: 0o755 }) as const,
  );
  const initialImage = images.length === 0 ? fresh : images;
  let fsSync: OpfsFsSync;
  const vfs = new ReplicaVfs(store, () => fsSync);
  try {
    fsSync = new OpfsFsSync(root, vfs, { ...options, replica: store, initialImage });
  } catch (error) {
    store.closeAfter(Promise.resolve());
    throw error;
  }
  return { vfs, fsSync, ...(store.layoutIssue ? { layoutIssue: store.layoutIssue } : {}) };
}
