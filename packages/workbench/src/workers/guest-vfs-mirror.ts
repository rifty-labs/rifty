// ADR-0628: the owner's VFS metadata mirror, taken from the spawn spec before guest code runs.
import { inheritVfsMirror } from '@riftydev/kernel/internal';
import type { WorkerSpawnSpec } from '@riftydev/kernel/worker-entry';
import type { FsSync } from '@riftydev/vfs';
import { mirrorReads } from '@riftydev/vfs/internal';

let mirror: SharedArrayBuffer | null | undefined;

/** Pre-entry: hold the buffer here, pass it to this realm's spawns, lock both. */
export function adoptGuestVfsMirror(spec: WorkerSpawnSpec): void {
  if (mirror !== undefined) return;
  mirror = spec.vfsMirror ?? null;
  inheritVfsMirror(mirror);
}

/** `relay` with metadata reads from the mirror; `relay` itself where no mirror reached this realm. */
export function guestMirrorReads<T extends FsSync>(relay: T): T {
  return mirror ? mirrorReads(relay, mirror) : relay;
}
