// ADR-0628: the owner's VFS mirrors (metadata and file bytes), taken from the spawn spec before guest code runs.
import { inheritVfsMirrors } from '@riftydev/kernel/internal';
import type { WorkerSpawnSpec } from '@riftydev/kernel/worker-entry';
import type { FsSync } from '@riftydev/vfs';
import { mirrorReads } from '@riftydev/vfs/internal';

let mirrors: readonly SharedArrayBuffer[] | undefined;

/** Pre-entry: hold the buffers here, pass them to this realm's spawns, lock both. */
export function adoptGuestVfsMirrors(spec: WorkerSpawnSpec): void {
  if (mirrors !== undefined) return;
  mirrors = spec.vfsMirrors ?? [];
  inheritVfsMirrors(mirrors);
}

/** `relay` with metadata and file reads answered by each mirror under its root; `relay` where none reached. */
export function guestMirrorReads<T extends FsSync>(relay: T): T {
  let view = relay;
  for (const buffer of mirrors ?? []) view = mirrorReads(view, buffer);
  return view;
}
