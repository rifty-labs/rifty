/**
 * Runtime backend selection for the VFS layer (ADR-0013 via ADR-0072).
 *
 * Browser Worker realms with sync-access-handle capability prefer OPFS for
 * persistence; everything else (Node, main windows, unsupported browsers)
 * uses memory. OPFS is a value the realm's starter hands in (`opfs-storage.ts`):
 * this module imports none of it, so a realm started without it runs in memory.
 *
 * Realm-aware: even when OPFS is available on the main thread,
 * `OpfsFsSync` (sync side) only works inside a Worker — so wiring the
 * sync surface to OPFS must happen from the Worker that will call
 * `fs.readFileSync`, the same realm where `initializeBackend()` runs.
 */

import type { OpfsLayoutIssue, ReplicaAdmissionEvent } from './opfs-replica-types.ts';
import type { OpfsStorage } from './opfs-storage.ts';
import { type VfsStorageOptions, captureVfsStorageOptions } from './storage-options.ts';
import { installMemoryFs } from './sync-mirror.ts';

/** Why a realm whose starter left OPFS out is in memory, or refuses a storage request. */
const OPFS_LEFT_OUT = "OPFS storage is not in this sandbox: add the 'opfs' capability";

/** A storage request no backend of this realm can meet. */
function storageCapabilityError(message: string): Error {
  return Object.assign(new Error(message), {
    name: 'StorageCapabilityError',
    code: 'ERR_STORAGE_CAPABILITY',
  });
}

/**
 * Wires the active backend in one call; both `syncMirror()` and
 * `asyncVfs()` then point at the selected (OPFS- or memory-paired) backend.
 * `opfs` is the realm's OPFS storage, or `undefined` when its starter left it out: then any
 * storage request but `ephemeral` throws `StorageCapabilityError` naming the `opfs` capability, and
 * no request at all runs in memory with that text as `reason`.
 */
export async function initializeBackend(
  opfs: OpfsStorage | undefined,
  options?: VfsStorageOptions,
  onAdmission?: (event: ReplicaAdmissionEvent) => void,
  /** Directories a replica with nothing restored opens with: no write, saved by its first mutation. */
  dirs?: readonly string[],
): Promise<{ backend: 'opfs' | 'memory'; layoutIssue?: OpfsLayoutIssue; reason?: string }> {
  const storage = captureVfsStorageOptions(options);
  if (storage?.persistence === 'ephemeral') {
    installMemoryFs();
    return { backend: 'memory' };
  }
  if (opfs === undefined) {
    if (storage !== undefined) throw storageCapabilityError(OPFS_LEFT_OUT);
    installMemoryFs();
    return { backend: 'memory', reason: OPFS_LEFT_OUT };
  }
  const choice = opfs.isSupported() ? 'opfs' : 'memory';
  let layoutIssue: OpfsLayoutIssue | undefined;
  if (choice === 'opfs') {
    const namespace = storage?.namespace;
    let root: FileSystemDirectoryHandle;
    try {
      const origin = await opfs.acquireRoot();
      root =
        namespace === undefined
          ? origin
          : await origin.getDirectoryHandle(namespace, { create: true });
    } catch (cause) {
      if (storage === undefined) throw cause;
      const native = cause instanceof Error ? cause : new Error(String(cause));
      throw Object.assign(
        new Error(`OPFS storage unavailable: ${native.name}: ${native.message}`, { cause: native }),
        {
          name: 'StorageUnavailableError',
          code: 'ERR_STORAGE_UNAVAILABLE',
        },
      );
    }
    if (storage === undefined) await opfs.install(root);
    else ({ layoutIssue } = await opfs.install(root, { layout: 'replica', onAdmission, dirs }));
  } else {
    if (storage !== undefined) {
      const missingWritable =
        typeof FileSystemFileHandle !== 'undefined' &&
        typeof FileSystemFileHandle.prototype.createWritable !== 'function';
      throw storageCapabilityError(
        missingWritable
          ? 'OPFS is unavailable: FileSystemFileHandle.createWritable is required'
          : 'OPFS is unavailable in this realm',
      );
    }
    installMemoryFs();
  }
  return { backend: choice, ...(layoutIssue === undefined ? {} : { layoutIssue }) };
}
