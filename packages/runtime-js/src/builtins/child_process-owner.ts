import { turnMustWait } from '@riftydev/io/internal';
import { runNodeCallback } from './node-callback.ts';
import {
  type ActiveNodeProcessBootstrap,
  readActiveNodeProcess,
  readActiveNodeProcessBootstrap,
  sameRealmCallbacks,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { isNodeProcessExiting, readNodeProcessTerminal } from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';

const realm = globalThis as { process?: unknown };

/** Scope only the synchronous call. A public process replacement isn't a bootstrap. */
export function inProcess<T>(
  value: unknown,
  bootstrap: Pick<ActiveNodeProcessBootstrap, 'process' | 'federated'> | null,
  run: () => T,
): T {
  const leave = enterProcess(value, bootstrap);
  try {
    return run();
  } finally {
    leave();
  }
}

/** The same without a frame of its own around the call; gives the way back. */
export function enterProcess(
  value: unknown,
  bootstrap: Pick<ActiveNodeProcessBootstrap, 'process' | 'federated'> | null,
): () => void {
  const previous = realm.process;
  const active = readActiveNodeProcessBootstrap();
  realm.process = value;
  setActiveNodeProcessBootstrap(bootstrap?.process ?? null, bootstrap?.federated);
  return () => {
    setActiveNodeProcessBootstrap(active?.process ?? null, active?.federated);
    realm.process = previous;
  };
}

/** A child may itself spawn. Keep its callbacks out of the launched process's catch. */
export function captureParent() {
  const value = realm.process;
  const bootstrap = readActiveNodeProcessBootstrap();
  const process = publicNodeProcess();
  const owner = sameRealmCallbacks(bootstrap?.process ?? null);
  const current = () => readActiveNodeProcess() === (bootstrap?.process ?? null);
  // Synchronous abort still runs inside exit listeners. A root's natural exit
  // stops later tasks even before the host publishes its terminal.
  const ended = owner?.retired ?? (() => readNodeProcessTerminal(process) !== null);
  const retired = owner?.retired ?? (() => isNodeProcessExiting(process) || ended());
  const run = <T>(fn: () => T) => inProcess(value, bootstrap, fn);

  // A throw ends this callback's own turn before the next queued event.
  const deliverQueued = (fn: () => void) => {
    if (retired()) return;
    if (owner) return owner.invoke(fn);
    run(() => {
      try {
        fn();
      } catch (error) {
        const terminal = readNodeProcessTerminal(process);
        if (terminal === null || terminal !== error) throw error;
      }
    });
  };
  // A synchronous caller (e.g. a child writing to its parent) must not catch the throw.
  const deliverInline = (fn: () => void) => runNodeCallback(deliverQueued, fn);
  // What the parent reads through a 'pipe' and the child's end, in the order made: none overtakes one still
  // waiting for its turn, as the child's end from its own tick did its output (B44).
  let waiting = 0;
  const deliverOutput = (fn: () => void) => {
    const again = () => {
      waiting--;
      deliverInline(fn);
    };
    if (!turnMustWait(again, waiting > 0)) return deliverInline(fn);
    waiting++;
  };
  return {
    run,
    deliverQueued,
    deliverInline,
    deliverOutput,
    owner,
    process,
    current,
    ended,
    retired,
    abortPending: false,
  };
}

export type SameRealmParent = ReturnType<typeof captureParent>;
