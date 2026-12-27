/// <reference lib="webworker" />
import type { NO_COI_CHILD_NAME } from '@riftydev/runtime-js/internal';

declare const self: DedicatedWorkerGlobalScope;

// No value import here: it would load before either graph below is asked for. `typeof` keeps the
// name equal to the spawner's at compile time.
const CHILD_NAME: typeof NO_COI_CHILD_NAME = 'rifty-no-coi-node-child/v1';

/**
 * Node's `SharedArrayBuffer`, which packages read as they load (jsdom's webidl-conversions). Without
 * cross-origin isolation a browser hides the global, not the class: the memory works in this thread, and
 * the browser refuses to clone it to another (ADR-0694). Before either graph: rifty's modules, too, read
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

async function start(): Promise<void> {
  installSharedArrayBuffer();
  if (self.name === CHILD_NAME) {
    (await import('./no-coi-child-entry.ts')).startNoCoiChild();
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
  await import('./no-coi-toolchain-owner.ts');
}

// A rejected import alone is silent outside this realm; a reported error reaches the Worker object.
start().catch(reportError);
