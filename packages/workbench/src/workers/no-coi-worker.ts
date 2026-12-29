/// <reference lib="webworker" />
import type {
  NO_COI_CHILD_NAME,
  NoCoiChildComposition,
  installNoCoiChildWorker,
} from '@riftydev/runtime-js/internal';

declare const self: DedicatedWorkerGlobalScope;

// No value import here: the Worker entry's static graph is this module, which every realm loads
// before either stage. `typeof` keeps the name equal to the spawner's at compile time.
const CHILD_NAME: typeof NO_COI_CHILD_NAME = 'rifty-no-coi-node-child/v1';

/**
 * A child module: its composition and the child starter it re-exports, so one `import()` gives both
 * (as a program module's `list` beside `install`).
 */
export interface NoCoiChildModule {
  readonly composition: NoCoiChildComposition;
  readonly installNoCoiChildWorker: typeof installNoCoiChildWorker;
}

declare const handed: unique symbol;
/** The child stage as the dispatch hands it to the owner stage: no other value has this type. */
export type NoCoiChild = (() => Promise<NoCoiChildModule>) & { readonly [handed]: true };

/**
 * A no-COI Worker's two stages: each imports the host's module for its realm. The child module is
 * stated once: a child realm starts its composition, the owner caches and checks the same loader.
 */
export interface NoCoiWorkerStages {
  readonly child: () => Promise<NoCoiChildModule>;
  /** Ends in `startNoCoiOwner(composition, child)`. `void`: a bare `import()` is a type error. */
  readonly owner: (child: NoCoiChild) => Promise<void>;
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

function start({ owner, child }: NoCoiWorkerStages): Promise<void> {
  installSharedArrayBuffer();
  // One turn after the module, as an `await` of it was.
  if (self.name === CHILD_NAME)
    return child().then((module) => module.installNoCoiChildWorker(module.composition));
  // The runtime Worker picks its storage by this mark when it starts.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  // The owner fetches what runs a program itself, beside opening (ADR-0620).
  return owner(child as NoCoiChild);
}

/**
 * The no-COI Worker's dispatch: a child realm (by its Worker name) runs the
 * child stage, any other the owner. Call it from the Worker entry, which imports nothing else: child
 * realms load the entry too. Settles with the stage, a failure reported.
 */
export function startNoCoiWorker(stages: NoCoiWorkerStages): Promise<void> {
  // A rejected import alone is silent outside this realm; a reported error reaches the Worker object.
  return start(stages).catch(reportError);
}
