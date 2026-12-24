/**
 * `@riftydev/runtime-js/install-process`: registers the pre-entry hook of `./node-runtime.ts` and
 * every builtin runtime-js has, at module load — host bundles wire both in by importing this
 * BEFORE `@riftydev/kernel/worker-entry`:
 *
 * ```ts
 * import '@riftydev/runtime-js/install-process';
 * import '@riftydev/kernel/worker-entry';
 * ```
 */
import { registerBuiltins } from '@riftydev/io';
import { setKernelPreEntryHook } from '@riftydev/kernel';
import { nodeFetch } from '../builtins/fetch/install.ts';
import { vmBuiltins } from '../builtins/groups/vm.ts';
import { ensureRuntimeJsBuiltinsRegistered } from '../builtins/index.ts';
import {
  installNodeRuntime as install,
  installNodeProcessShim as installShim,
} from './node-runtime.ts';

/** Host bootstrap key for the QuickJS asset consumed by this pre-entry installer. */
export { QUICKJS_WASM_URL_ENV } from '../builtins/vm/engine-name.ts';
export type { NodeProcessShim } from './node-runtime.ts';

export function installNodeProcessShim(
  ...args: Parameters<typeof installShim>
): ReturnType<typeof installShim> {
  ensureRuntimeJsBuiltinsRegistered();
  return installShim(...args);
}

/** The pre-entry hook, for hosts that register it themselves (`setKernelPreEntryHook`); Node's fetch. */
export function installNodeRuntime(
  spec: Parameters<typeof install>[0],
  hostRuntime?: 'node',
): ReturnType<typeof install> {
  ensureRuntimeJsBuiltinsRegistered();
  registerBuiltins([vmBuiltins]);
  return install(spec, nodeFetch, hostRuntime);
}

setKernelPreEntryHook(installNodeRuntime);
