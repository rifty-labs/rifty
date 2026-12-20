/// <reference lib="webworker" />
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
/**
 * `@riftydev/runtime-js/internal/runtime-worker`: the runtime Worker's boot. `startRuntimeWorker`
 * takes what runs a program at start (Node's globals before storage, as an entry with its own
 * builtin list wants); `bootRuntimeWorker` with a `load` source leaves it for later.
 */
import { writeProcessStdin } from './builtins/process.ts';
import { createRuntimeProgram, installRuntimeGlobals } from './runtime-program.ts';
import { bootRuntimeWorker } from './runtime-worker-boot.ts';

export { bootRuntimeWorker, type RuntimeProgramSource } from './runtime-worker-boot.ts';
// The selected `vm` engine's code: a realm that registers `node:vm` after boot loads it itself.
export { loadSelectedVmEngine } from './builtins/vm/engine-name.ts';
export {
  createRuntimeProgram,
  installRuntimeGlobals,
  type RuntimeProgram,
} from './runtime-program.ts';

/** Boots the runtime in this realm, once; the entry has registered its builtins and hands its OPFS storage. */
export function startRuntimeWorker(
  opfs: OpfsStorage | undefined,
): ReturnType<typeof bootRuntimeWorker> {
  return bootRuntimeWorker(
    {
      installGlobals: installRuntimeGlobals,
      writeStdin: writeProcessStdin,
      create: createRuntimeProgram,
    },
    opfs,
  );
}
