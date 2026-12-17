/**
 * Public surface of the module loader.
 *
 * One factory: `createModuleLoader(vfs, opts)`. The returned object exposes
 * synchronous CJS `require()` and asynchronous ESM `import()`. CJS and ESM
 * share the same resolver and module registry — see D-003. The `vfs`
 * argument is `@riftydev/vfs:FsSync` (ADR-0037) — the loader and `node:fs`
 * share one backing tree per Worker realm.
 *
 * A host's entry: its loader has every builtin runtime-js has. A realm that lists its own
 * (`builtins/groups`) takes the loader from `./loader.ts`.
 */
import type { FsSync } from '@riftydev/vfs';
import { ensureRuntimeJsBuiltinsRegistered } from '../builtins/index.ts';
import {
  type ModuleLoader,
  type ModuleLoaderOptions,
  createModuleLoader as create,
} from './loader.ts';

export function createModuleLoader(vfs: FsSync, opts?: ModuleLoaderOptions): ModuleLoader {
  ensureRuntimeJsBuiltinsRegistered();
  return create(vfs, opts);
}
export type { ModuleLoader, ModuleLoaderOptions, TransformSourceHook } from './loader.ts';
export type { PathAliases, ResolvedModule, ModuleKind } from './resolver.ts';
export { createTwinSubstitutionHook } from './twin-substitution.ts';
export type {
  EnsureTwinFn,
  TwinRedirectEvent,
  TwinRedirectRule,
  TwinSubstitution,
  TwinSubstitutionOptions,
} from './twin-substitution.ts';
export { ModuleLoadError } from './errors.ts';
export { preloadTsconfigPaths } from './tsconfig-preload.ts';
