/// <reference lib="webworker" />
import type { NO_COI_CHILD_NAME } from '@riftydev/runtime-js/internal';

declare const self: DedicatedWorkerGlobalScope;

// No value import here: it would load before either graph below is asked for. `typeof` keeps the
// name equal to the spawner's at compile time.
const CHILD_NAME: typeof NO_COI_CHILD_NAME = 'rifty-no-coi-node-child/v1';

async function start(): Promise<void> {
  if (self.name === CHILD_NAME) {
    (await import('./no-coi-child-entry.ts')).startNoCoiChild();
    return;
  }
  // The runtime Worker module picks its storage by this mark while it evaluates.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  // Asked for now, or the first child waits for the network. If it fails, that child reports it.
  import('./no-coi-child-entry.ts').catch(() => {});
  await import('./no-coi-toolchain-owner.ts');
}

// A rejected import alone is silent outside this realm; a reported error reaches the Worker object.
start().catch(reportError);
