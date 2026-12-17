/**
 * Registry of Node-compatible built-ins for our module loader.
 *
 * Each factory returns the CJS-shape `module.exports`. The loader materialises
 * one record-owned ESM namespace, so the same output works for both
 * `require('node:path')` and `import path from 'node:path'`.
 *
 * Importing this module registers every builtin runtime-js has: the public entries (`.`,
 * `./loader`, `./install-process`, `./builtins/node-entry`) promise that. Worker entries and the
 * code they share import `./groups` and name theirs instead (`check:arch`).
 *
 * The registry itself is `@riftydev/io/builtin-registry.ts` (ADR-0035).
 */
import { type BuiltinGroup, registerBuiltins } from '@riftydev/io';
import { baseBuiltins } from './groups/base.ts';
import { childProcessBuiltins } from './groups/child-process.ts';
import { wasiBuiltins } from './groups/wasi.ts';
import { workerThreadsBuiltins } from './groups/worker-threads.ts';
import { installKernelWorkers } from './kernel-workers.ts';
import vm from './vm/index.ts';

export {
  isBuiltinSpecifier,
  listBuiltins,
  loadBuiltin,
  registerBuiltin,
  type BuiltinFactory,
} from '@riftydev/io';
export { refreshRuntimeJsProcessBuiltin } from './groups/base.ts';

/** `groups/vm.ts` without the QuickJS loader: `./install-process` adds it, an isolate guest has none. */
const vmBuiltins: BuiltinGroup = { builtins: { vm: () => vm } };

/** The public factories call it too: a bundler may drop this module's load, never a call it needs. */
export function ensureRuntimeJsBuiltinsRegistered(): void {
  installKernelWorkers();
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    vmBuiltins,
    wasiBuiltins,
  ]);
}

ensureRuntimeJsBuiltinsRegistered();
