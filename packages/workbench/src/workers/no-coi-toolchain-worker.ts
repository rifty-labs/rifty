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
  // The runtime Worker picks its storage by this mark when it starts.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  // The stock composition: every group and part (ADR-0622). The owner fetches what runs a program
  // itself, beside opening (ADR-0620).
  (await import('./no-coi-toolchain-owner.ts')).startNoCoiOwner({
    program: () => import('./no-coi-stock-program.ts'),
    childEntry: () => import('./no-coi-child-entry.ts'),
    savedToolchain: () => import('./no-coi-saved-toolchain.ts'),
    snapshotApplication: () => import('./no-coi-snapshot-application.ts'),
    install: {
      installer: () => import('./no-coi-toolchain-install.ts'),
      claims: () => import('./no-coi-install-claims.ts'),
      request: () => import('../glue/npm-shell-command.ts'),
    },
    projectCommand: () => import('./no-coi-project-command.ts'),
  });
}

// A rejected import alone is silent outside this realm; a reported error reaches the Worker object.
start().catch(reportError);
