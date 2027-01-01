/**
 * OPFS storage, the value a realm's starter hands `initializeBackend` (`boot.ts`): the paired
 * OPFS backend (ADR-0013 via ADR-0072) and what selects it (ADR-0372, ADR-0476). A realm whose
 * starter leaves it out never requests this module's graph and runs in memory.
 */

import { initializeBackend } from './boot.ts';
import { OpfsPreloadError } from './opfs-preload.ts';
import type { OpfsLayoutIssue, ReplicaAdmissionEvent } from './opfs-replica-types.ts';
import { createReplicaPair } from './opfs-replica.ts';
import { OpfsFsSync } from './opfs-sync.ts';
import { OpfsVfs, acquireOpfsRoot } from './opfs.ts';
import type { VfsStorageOptions } from './storage-options.ts';
import { setStoreSpace, siteStorageSpace } from './store-space.ts';
import { setSyncMirror } from './sync-mirror.ts';
import type { Vfs } from './types.ts';

/**
 * Install OPFS as both the async {@link Vfs} surface and the sync
 * `FsSync` surface (ADR-0013). Must be called from a Worker realm
 * where `FileSystemSyncAccessHandle` is available. After this call,
 * `syncStore()` returns the `OpfsFsSync`; `syncMirror()`/`asyncVfs()` are the link views
 * over it and the paired `OpfsVfs` (ADR-0596).
 */
export function installOpfsFs(
  root?: FileSystemDirectoryHandle,
  options?: { readonly ioReportTimeoutMs?: number; readonly layout?: 'files' },
): Promise<{ vfs: OpfsVfs; fsSync: OpfsFsSync }>;
export function installOpfsFs(
  root: FileSystemDirectoryHandle | undefined,
  options: {
    readonly ioReportTimeoutMs?: number;
    readonly layout: 'replica';
    readonly onAdmission?: (event: ReplicaAdmissionEvent) => void;
    readonly dirs?: readonly string[];
  },
): Promise<{ vfs: Vfs; fsSync: OpfsFsSync; layoutIssue?: OpfsLayoutIssue }>;
export async function installOpfsFs(
  root?: FileSystemDirectoryHandle,
  options: {
    readonly ioReportTimeoutMs?: number;
    readonly layout?: 'files' | 'replica';
    readonly onAdmission?: (event: ReplicaAdmissionEvent) => void;
    readonly dirs?: readonly string[];
  } = {},
): Promise<{ vfs: Vfs; fsSync: OpfsFsSync; layoutIssue?: OpfsLayoutIssue }> {
  const ioReportTimeoutMs = options.ioReportTimeoutMs;
  const layout = options.layout ?? 'files';
  if (layout !== 'files' && layout !== 'replica') throw new TypeError('Unknown OPFS layout');
  const mount = root ?? (await acquireOpfsRoot());
  if (layout === 'replica') {
    const pair = await createReplicaPair(mount, options);
    setSyncMirror(pair.fsSync, { async: pair.vfs, modesKept: true });
    setStoreSpace(siteStorageSpace());
    return pair;
  }
  const vfs = new OpfsVfs(mount);
  // Pair the async surface into the sync mirror (ADR-0072) so write-through
  // and boot preload route through OPFS. Passing the structural
  // `PairedAsyncSurface` (which `OpfsVfs` satisfies) avoids a reverse import of
  // `OpfsVfs` into `opfs-sync.ts`.
  const fsSync = await OpfsFsSync.init(vfs, mount, { ioReportTimeoutMs });
  // Modes in memory only: a reload reads 0o644 (compat fs.md).
  setSyncMirror(fsSync, { async: vfs, modesKept: false });
  setStoreSpace(siteStorageSpace());
  return { vfs, fsSync };
}

/** What `initializeBackend` takes to offer OPFS. */
export const opfsStorage = Object.freeze({
  /** This realm can host the paired sync backend (ADR-0372, ADR-0476). */
  isSupported: (): boolean => OpfsFsSync.isSupported(),
  acquireRoot: acquireOpfsRoot,
  install: installOpfsFs,
  /** A persisted tree that did not load: never a memory fallback. */
  PreloadError: OpfsPreloadError,
});
export type OpfsStorage = typeof opfsStorage;

/**
 * Returns `'opfs'` when this realm can host the paired sync OPFS backend,
 * otherwise `'memory'`. Pure — touches no global state.
 */
export function detectVfsBackend(): 'opfs' | 'memory' {
  return opfsStorage.isSupported() ? 'opfs' : 'memory';
}

/** Stable public backend result, OPFS offered; internal boot composition also retains diagnosis. */
export async function initBackend(options?: VfsStorageOptions): Promise<'opfs' | 'memory'> {
  return (await initializeBackend(opfsStorage, options)).backend;
}
