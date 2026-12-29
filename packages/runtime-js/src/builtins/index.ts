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
import {
  type BuiltinFactory,
  registerBuiltin as addBuiltin,
  isBuiltinSpecifier as isRegistered,
  listBuiltins as listRegistered,
  registerBuiltins,
} from '@riftydev/io';
import { baseBuiltins } from './groups/base.ts';
import { childProcessBuiltins } from './groups/child-process.ts';
import { nodeTestBuiltins } from './groups/node-test.ts';
import { readlineBuiltins } from './groups/readline.ts';
import { wasiBuiltins } from './groups/wasi.ts';
import { webStreamsBuiltins } from './groups/web-streams.ts';
import { workerThreadsBuiltins } from './groups/worker-threads.ts';
import { zlibBuiltins } from './groups/zlib.ts';
import { installKernelWorkers } from './kernel-workers.ts';
import { vmModule } from './vm/group.ts';

export { loadBuiltin, type BuiltinFactory } from '@riftydev/io';
export { refreshRuntimeJsProcessBuiltin } from './groups/base.ts';

/** Every public function that needs them calls it too: a bundler may drop this module's load. */
export function ensureRuntimeJsBuiltinsRegistered(): void {
  installKernelWorkers();
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    readlineBuiltins,
    webStreamsBuiltins,
    vmModule,
    wasiBuiltins,
    zlibBuiltins,
    nodeTestBuiltins,
  ]);
}

ensureRuntimeJsBuiltinsRegistered();

export function registerBuiltin<T>(name: string, factory: BuiltinFactory<T>): void {
  ensureRuntimeJsBuiltinsRegistered();
  addBuiltin(name, factory);
}

export function isBuiltinSpecifier(specifier: string): boolean {
  ensureRuntimeJsBuiltinsRegistered();
  return isRegistered(specifier);
}

export function listBuiltins(): string[] {
  ensureRuntimeJsBuiltinsRegistered();
  return listRegistered();
}
