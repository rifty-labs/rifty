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

// Dynamic Function bodies and sloppy this read the actual realm. Swap the same
// globals as the lexical child scope, including on nested callbacks to the parent.
const { keys, getOwnPropertyDescriptor, defineProperty, setPrototypeOf } = Object;
const deleteProperty = Reflect.deleteProperty;
const rootSlots = Object.create(null) as Record<string, PropertyDescriptor | undefined>;
function switchPerformance(from?: object, to?: object) {
  if (from === to) return;
  const names = keys(to ?? from!);
  for (let i = 0; i < names.length; i++) {
    const key = names[i]!;
    if (!from) rootSlots[key] = getOwnPropertyDescriptor(realm, key);
    const slot = to ? getOwnPropertyDescriptor(to, key) : rootSlots[key];
    if (slot && to) slot.enumerable = key === 'performance';
    if (slot) defineProperty(realm, key, setPrototypeOf(slot, null));
    else deleteProperty(realm, key);
  }
}

/** Scope only the synchronous call. A public process replacement isn't a bootstrap. */
export function inProcess<T>(
  value: unknown,
  bootstrap: Pick<ActiveNodeProcessBootstrap, 'process' | 'federated'> | null,
  run: () => T,
): T {
  const previous = realm.process;
  const active = readActiveNodeProcessBootstrap();
  const from = sameRealmCallbacks()?.performanceGlobals;
  const to = sameRealmCallbacks(bootstrap?.process ?? null)?.performanceGlobals;
  switchPerformance(from, to);
  realm.process = value;
  setActiveNodeProcessBootstrap(bootstrap?.process ?? null, bootstrap?.federated);
  try {
    return run();
  } finally {
    setActiveNodeProcessBootstrap(active?.process ?? null, active?.federated);
    realm.process = previous;
    switchPerformance(to, from);
  }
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
  return {
    run,
    deliverQueued,
    deliverInline,
    owner,
    process,
    current,
    ended,
    retired,
    abortPending: false,
  };
}

export type SameRealmParent = ReturnType<typeof captureParent>;
