/**
 * The QuickJS engine of this realm as the sync `vm` surface sees it. No engine code here: it
 * arrives by `quickjs-loader.ts`, at an async point before the program that selected it runs.
 */

import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import { readRuntimeGlobal } from '../../internal/worker-globals.ts';
import type { VmEngine } from './types.ts';

let loadFailure: { readonly error: unknown } | null = null;

/** The last load's failure, so the program's `vm` call names it; `null` clears it. */
export function setQuickjsLoadFailure(failure: { readonly error: unknown } | null): void {
  loadFailure = failure;
}

function unavailable(): Error {
  if (loadFailure !== null) {
    const { error } = loadFailure;
    const reason = error instanceof Error ? error.message : String(error);
    return new Error(`QuickJS vm engine failed to load: ${reason}`, { cause: error });
  }
  return new Error(
    'QuickJS vm engine not preloaded. Call await ensureVmEngineReady() at boot ' +
      '(joined to the worker boot promise) before any synchronous vm.* sandbox call.',
  );
}

/** The loaded {@link QuickJSWASMModule}; throws until `ensureVmEngineReady()` resolved. */
export function getQuickJsModuleSync(): QuickJSWASMModule {
  const moduleSync = readRuntimeGlobal('quickjsModuleSync');
  if (moduleSync === null) throw unavailable();
  return moduleSync;
}

function loaded(): VmEngine {
  const engine = readRuntimeGlobal('quickjsEngine');
  if (engine === null) throw unavailable();
  return engine;
}

/** The realm's loaded engine, looked up per operation; a run before the load throws. */
export const quickjsEngine: VmEngine = {
  name: 'quickjs',
  initContext: (context, codeGeneration) => loaded().initContext(context, codeGeneration),
  runInContext: (code, context, filename) => loaded().runInContext(code, context, filename),
  compile: (code, filename) => ({ code, filename }),
  runCompiled: (script, context) => loaded().runCompiled(script, context),
  disposeContext: (context) => loaded().disposeContext(context),
};
