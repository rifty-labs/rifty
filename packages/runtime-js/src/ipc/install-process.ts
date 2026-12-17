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
import { setKernelPreEntryHook } from '@riftydev/kernel';
import { ensureRuntimeJsBuiltinsRegistered } from '../builtins/index.ts';
import { ensureVmEngineReady } from '../builtins/vm/quickjs-loader.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { installNodeRuntime as install } from './node-runtime.ts';

/** Host bootstrap key for the QuickJS asset consumed by this pre-entry installer. */
export { QUICKJS_WASM_URL_ENV } from '../builtins/vm/engine-name.ts';
export { type NodeProcessShim, installNodeProcessShim } from './node-runtime.ts';

/** The pre-entry hook, for hosts that register it themselves (`setKernelPreEntryHook`). */
export function installNodeRuntime(
  ...args: Parameters<typeof install>
): ReturnType<typeof install> {
  ensureRuntimeJsBuiltinsRegistered();
  groupHooks.loadQuickjs = ensureVmEngineReady;
  return install(...args);
}

setKernelPreEntryHook(installNodeRuntime);
