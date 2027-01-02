/// <reference lib="webworker" />
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
/**
 * `@riftydev/runtime-js/internal/runtime-worker`: the runtime Worker's boot. `startRuntimeWorker`
 * takes what runs a program at start (Node's globals before storage, as an entry with its own
 * builtin list wants); `bootRuntimeWorker` with a `load` source leaves it for later.
 */
import type { NodeFetch } from './builtins/fetch-globals.ts';
import { installGuestHardwareConcurrency } from './builtins/guest-cpus.ts';
import { writeProcessStdin } from './builtins/process.ts';
import {
  installUnhandledErrorTrap,
  installUnhandledRejectionTrap,
} from './internal/realm-error-traps.ts';
import { createRuntimeProgram, installRuntimeGlobals } from './runtime-program.ts';
import { bootRuntimeWorker } from './runtime-worker-boot.ts';
import { answerRootEnds } from './runtime-worker-root.ts';

export { bootRuntimeWorker, type RuntimeProgramSource } from './runtime-worker-boot.ts';
// Where a program has shared memory and rifty started the realm: the no-COI owner.
export { installSharedMemoryTolerantTextDecoder } from './ipc/worker-realm-compat.ts';
// The selected `vm` engine's code: a realm that registers `node:vm` after boot loads it itself.
export { loadSelectedVmEngine } from './builtins/vm/engine-name.ts';
export {
  createRuntimeProgram,
  installRuntimeGlobals,
  type RuntimeProgram,
} from './runtime-program.ts';

/**
 * Boots the runtime in this realm, once; the entry has registered its builtins and hands its OPFS
 * storage (`undefined`: left out) and its `fetch` (Node's `nodeFetch` or io's `fetchAbsent`). No
 * argument throws: a host written for the zero-argument boot would otherwise run in memory
 * unannounced; no `fetch` throws too, before anything installs: a host written for
 * `startRuntimeWorker(opfs)` is told what to hand.
 */
export function startRuntimeWorker(
  ...handed: [opfs: OpfsStorage | undefined, fetch: NodeFetch]
): ReturnType<typeof bootRuntimeWorker> {
  // Typed callers cannot omit them; an untyped one can.
  if ((handed.length as number) === 0)
    throw new TypeError(
      "startRuntimeWorker(opfs): hand `opfsStorage` from '@riftydev/vfs/internal/opfs', or undefined to leave OPFS out",
    );
  const fetch = handed[1];
  if (typeof fetch !== 'function')
    throw new TypeError(
      "startRuntimeWorker(opfs, fetch): hand `nodeFetch` from '@riftydev/runtime-js/internal/worker-realm', or `fetchAbsent` from '@riftydev/io' to leave Node's fetch out",
    );
  return bootRuntimeWorker(
    {
      installGlobals: () => {
        // Its realm's errors are its processes', not the browser's (B45).
        installUnhandledRejectionTrap();
        installUnhandledErrorTrap();
        installRuntimeGlobals(fetch);
        // The generic Worker's realm is the guest's (ADR-0629); the no-COI toolchain's is shared.
        installGuestHardwareConcurrency();
      },
      writeStdin: writeProcessStdin,
      create: () => answerRootEnds(createRuntimeProgram()),
    },
    handed[0],
  );
}
