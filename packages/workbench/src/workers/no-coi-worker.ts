/// <reference lib="webworker" />
import type { NO_COI_CHILD_NAME } from '@riftydev/runtime-js/internal';

declare const self: DedicatedWorkerGlobalScope;

// No value import here: the Worker entry's static graph is this module, which every realm loads
// before either stage. `typeof` keeps the name equal to the spawner's at compile time.
const CHILD_NAME: typeof NO_COI_CHILD_NAME = 'rifty-no-coi-node-child/v1';

/** A no-COI Worker's two stages, each the `import()` of the host's module for that realm. */
export interface NoCoiWorkerStages {
  /** The owner's module: the owner starts while its graph evaluates (`startNoCoiOwner`). */
  readonly owner: () => Promise<unknown>;
  /** A child realm's module: its starter runs the child (`installNoCoiChildWorker`). */
  readonly child: () => Promise<{ readonly startNoCoiChild: () => void }>;
}

/**
 * Node's `SharedArrayBuffer`, which packages read as they load (jsdom's webidl-conversions). Without
 * cross-origin isolation a browser hides the global, not the class: the memory works in this thread, and
 * the browser refuses to clone it to another (ADR-0694). Before either stage: rifty's modules, too, read
 * it as they load. An engine without shared memory keeps the name absent.
 */
function installSharedArrayBuffer(): void {
  if (typeof SharedArrayBuffer !== 'undefined') return;
  let value: unknown;
  try {
    const { buffer } = new WebAssembly.Memory({ shared: true, initial: 0, maximum: 0 });
    value = buffer.constructor;
  } catch {
    return;
  }
  if (value === ArrayBuffer) return;
  Object.defineProperty(globalThis, 'SharedArrayBuffer', {
    value,
    writable: true,
    configurable: true,
  });
}

async function start({ owner, child }: NoCoiWorkerStages): Promise<void> {
  installSharedArrayBuffer();
  if (self.name === CHILD_NAME) {
    (await child()).startNoCoiChild();
    return;
  }
  // The runtime Worker picks its storage by this mark when it starts.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  // The owner fetches what runs a program itself, beside opening (ADR-0620).
  await owner();
}

/**
 * The no-COI Worker's dispatch, one for every composition: a child realm (by its Worker name) runs the
 * child stage, any other the owner. Call it from the Worker entry, which imports nothing else: child
 * realms load the entry too.
 */
export function startNoCoiWorker(stages: NoCoiWorkerStages): void {
  // A rejected import alone is silent outside this realm; a reported error reaches the Worker object.
  start(stages).catch(reportError);
}
