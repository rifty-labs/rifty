/// <reference lib="webworker" />
/**
 * The page's `stop` before its final flush of the no-COI owner (ADR-0697). In its turn nothing the
 * realm runs reaches the page but fs answers, a child's fs request gets no answer and the program's
 * servers end. The program dies at the end of its first turn with no fs request of its own in
 * flight (what it began lands), or, still at it `within` ms after the stop, where it stands; then the
 * store takes no more writes and the flush follows, answering an error in the second case. The
 * Worker runs on only for the flush: it ends itself with that answer (`last`, ADR-0377), or the page
 * ends it, also at its total bound.
 */
import { stopNoCoiChildRequests } from '@riftydev/runtime-js/internal/runtime-worker-boot';
import type { FsSync } from '@riftydev/vfs';

declare const self: DedicatedWorkerGlobalScope;
/** The host's, at load: a program's take their place later. */
const { setTimeout: hostSetTimeout, Promise: HostPromise } = globalThis;

interface OwnerGuest {
  /** Its servers, claims and connections end; it runs on. */
  stopServing(): void;
  /** Settles at its first turn with no fs request of its own in flight (`untilNoIoRequest`): maybe
   * never, the bound is `stopOwner`'s. */
  untilQuiet(): Promise<void>;
  /** Now, in a host task of its own. */
  isQuiet(): boolean;
  stopGuest(): void;
}

/** The page's post, bound before a stop's filter: the ports open are told past it too (ADR-0706). */
export const toPage = self.postMessage.bind(self) as (
  message: unknown,
  transfer?: Transferable[],
) => void;

let stopped = false;
// At load, before any post is bound (the boot's, the owner's) and the name hidden (ADR-0703).
// Past the stop only fs answers: a result settled by the death (a run's `exit` 0) would lie, and the
// page's end rejects those calls.
self.postMessage = ((message: { type?: unknown } | null, transfer?: Transferable[]) => {
  if (!stopped || message?.type === 'fs-result') toPage(message, transfer);
}) as typeof self.postMessage;
let died = false;
let guest: OwnerGuest | undefined;

/** The owner's program as it installs: one after the stop serves nothing, and dies with it. */
export function ownGuest<T extends OwnerGuest>(installed: T): T {
  guest = installed;
  if (died) installed.stopGuest();
  else if (stopped) installed.stopServing();
  return installed;
}

/** Past the stop only the last flush's answer or the page ends the Worker, never its program's end or `close()`. */
export const ownerStopped = (): boolean => stopped;

let death: Promise<void> | undefined;

/** `store`: the realm's OPFS store (`closeAll` seals it; its drain, commit and flush go on). One
 * without it (no OPFS: the page sends no stop) throws: the stop answers that, unflushed. Settles
 * once the program is dead and the store sealed; rejects where it ran on past
 * `within` ms, its fs calls in flight, and was ended where it stood. */
export function stopOwner(store: FsSync, within: number): Promise<void> {
  if (death) return death;
  stopped = true;
  const seal = store as FsSync & { closeAll(): void };
  if (typeof seal.closeAll !== 'function') throw new TypeError('the realm store has no seal');
  stopNoCoiChildRequests();
  guest?.stopServing();
  // No program yet: none has a request to wait for.
  const quiet = guest ? guest.untilQuiet().then(() => true) : HostPromise.resolve(true);
  // Its last call may have ended since the last check.
  const over = new HostPromise<boolean>((end) =>
    hostSetTimeout(() => end(guest?.isQuiet() ?? true), within),
  );
  death = HostPromise.race([quiet, over]).then((quiet) => {
    seal.closeAll();
    died = true;
    guest?.stopGuest();
    if (!quiet) throw new Error('the program was ended with fs calls in flight');
  });
  return death;
}
