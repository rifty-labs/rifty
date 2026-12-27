/// <reference lib="webworker" />
/**
 * The page's `stop` before its final flush of the no-COI owner (ADR-0697): in one turn nothing the
 * realm runs reaches the page but fs answers, the store takes no more writes, a child's fs request
 * gets no answer and the guest dies. The Worker runs on only for the flush; the page ends it.
 */
import { stopNoCoiChildRequests } from '@riftydev/runtime-js/internal/runtime-worker-boot';
import type { FsSync } from '@riftydev/vfs';

declare const self: DedicatedWorkerGlobalScope;

interface OwnerGuest {
  stopGuest(): void;
}

let stopped = false;
let guest: OwnerGuest | undefined;

/** The owner's program as it installs: a stop before it reaches it then. */
export function ownGuest<T extends OwnerGuest>(installed: T): T {
  guest = installed;
  if (stopped) installed.stopGuest();
  return installed;
}

/** Past the stop the page ends the Worker, after its flush: the Worker does not close itself. */
export const ownerStopped = (): boolean => stopped;

/** `store`: the realm's OPFS store (`closeAll` seals it; its drain, commit and flush go on). One
 * without it (no OPFS: the page sends no stop) throws: the stop answers that, unflushed. */
export function stopOwner(store: FsSync): void {
  if (stopped) return;
  stopped = true;
  // A result settled by the death (a run's `exit` 0) would lie: the page's end rejects those calls.
  const post = self.postMessage.bind(self) as (message: unknown, transfer?: Transferable[]) => void;
  self.postMessage = ((message: { type?: unknown } | null, transfer?: Transferable[]) => {
    if (message?.type === 'fs-result') post(message, transfer);
  }) as typeof self.postMessage;
  (store as FsSync & { closeAll(): void }).closeAll();
  stopNoCoiChildRequests();
  guest?.stopGuest();
}
