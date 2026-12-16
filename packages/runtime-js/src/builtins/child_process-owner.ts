import {
  type ActiveNodeProcessBootstrap,
  readActiveNodeProcess,
  readActiveNodeProcessBootstrap,
  sameRealmCallbacks,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import {
  isNodeProcessExiting,
  readNodeProcessTerminal,
  runNodeCallback,
} from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';

const realm = globalThis as { process?: unknown };

/** Scope only the synchronous call. A public process replacement isn't a bootstrap. */
export function inProcess<T>(
  value: unknown,
  bootstrap: Pick<ActiveNodeProcessBootstrap, 'process' | 'federated'> | null,
  run: () => T,
): T {
  const previous = realm.process;
  const active = readActiveNodeProcessBootstrap();
  realm.process = value;
  setActiveNodeProcessBootstrap(bootstrap?.process ?? null, bootstrap?.federated);
  try {
    return run();
  } finally {
    setActiveNodeProcessBootstrap(active?.process ?? null, active?.federated);
    realm.process = previous;
  }
}

/** A child may itself spawn. Keep its callbacks out of the launched process's catch. */
export function captureParent() {
  const value = realm.process;
  const bootstrap = readActiveNodeProcessBootstrap();
  const process = publicNodeProcess();
  const owner = sameRealmCallbacks(bootstrap?.process ?? null);
  const current = () => readActiveNodeProcess() === (bootstrap?.process ?? null);
  // Natural exit stops tasks before a terminal exists. reallyExit can set only the terminal.
  const retired =
    owner?.retired ??
    (() => isNodeProcessExiting(process) || readNodeProcessTerminal(process) !== null);
  const run = <T>(fn: () => T) => inProcess(value, bootstrap, fn);
  const deliver = (fn: () => void) => {
    if (owner) return owner.invoke(fn);
    if (retired()) return;
    run(() =>
      runNodeCallback(() => {
        try {
          fn();
        } catch (error) {
          const terminal = readNodeProcessTerminal(process);
          if (terminal === null || terminal !== error) throw error;
        }
      }),
    );
  };
  return { run, deliver, owner, process, current, retired, abortPending: false };
}

export type SameRealmParent = ReturnType<typeof captureParent>;
