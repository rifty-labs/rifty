/**
 * Loading under `module.registerHooks()` as the loader sees it: `module-hooks.js`
 * (`hooked-loading.ts` and `module-hooks.ts`, by `tools/publishing/generate-module-hooks.mjs`), one
 * file the program's first registration reads (ADR-0640). This is the part every loader carries.
 */
import { Buffer, NotImplementedError } from '@riftydev/io';
import { isAbsolute, joinPath } from '@riftydev/vfs/internal';
import { isLoaderBuiltin } from '../builtins/module.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { setModuleFrames } from '../internal/error-stack-hook.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError } from '../internal/node-validators.ts';
import { URLConstructor, fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { CJS_CACHE_MISS } from './cjs-cache.ts';
import { compileCjsSource, registeredExtension } from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { hookedLoadingOver } from './hooked-loading-from-file.ts';
import type { HookedLoading, HookedLoadingSeams, createHookedLoading } from './hooked-loading.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { fileUrlToVfsPath } from './import-url.ts';
import { filenameToUrl, mainImporter } from './module-url.ts';
import { ERR_UNSUPPORTED_ESM_URL_SCHEME } from './not-found-errors.ts';
import { isTypeScriptFile, nodeExtname } from './resolved-module-read.ts';
import { withConditions } from './resolver-profile.ts';

/** The file's `sourceURL`. */
const NODE_FILE = 'node:internal/modules/customization_hooks';
// Before a program can replace them.
const globals = { Error, Map, RangeError, Set, TypeError, WeakMap };
/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = () => ({
  ...globals,
  Buffer,
  NotImplementedError,
  isAbsolute,
  joinPath,
  isLoaderBuiltin,
  getProcessCwd,
  invalidArgValue,
  nodeStartupOptions,
  ERR_INVALID_ARG_TYPE,
  nodeError,
  URLConstructor,
  fileURLFromResolvedPath,
  CJS_CACHE_MISS,
  compileCjsSource,
  registeredExtension,
  ModuleLoadError,
  refuseImportFormat,
  fileUrlToVfsPath,
  ERR_UNSUPPORTED_ESM_URL_SCHEME,
  filenameToUrl,
  mainImporter,
  isTypeScriptFile,
  nodeExtname,
  withConditions,
});

let create: typeof createHookedLoading | undefined;
function open(): typeof createHookedLoading {
  const opened = hookedLoadingOver(host());
  // Its frames under a hook are Node's file, not an `eval`.
  setModuleFrames(NODE_FILE, NODE_FILE, '', 0, []);
  return opened;
}

export interface LoaderHooks {
  /** The loader's one question on its fast path: whether any hook was ever registered. */
  readonly active: boolean;
  /** Under an `active` hook, or the first registration: reads the file. A failure is not kept. */
  readonly loading: HookedLoading;
  invalidate(id?: string): void;
}

export function createLoaderHooks(seams: HookedLoadingSeams): LoaderHooks {
  let loading: HookedLoading | undefined;
  return {
    get active() {
      return loading?.active === true;
    },
    get loading() {
      create ??= open();
      loading ??= create(seams);
      return loading;
    },
    invalidate: (id) => loading?.invalidate(id),
  };
}
