/**
 * Node's own loading path as the loader sees it: `module-hooks.js` (`hooked-loading.ts`, `module-hooks.ts`,
 * by `tools/publishing/generate-module-hooks.mjs`), one file (ADR-0640) that a program reads with its first
 * `module.registerHooks()`, replaced member of `Module` or call of one (ADR-0708). This is the part
 * every loader carries.
 */
import { Buffer, NotImplementedError, primordials } from '@riftydev/io';
import { isAbsolute, joinPath } from '@riftydev/vfs/internal';
import {
  type ModuleInstance,
  WRAPPER,
  isLoaderBuiltin,
  moduleParentOf,
} from '../builtins/module.ts';
import { dirname, resolve } from '../builtins/path.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { setModuleFrames } from '../internal/error-stack-hook.ts';
import { HostFunction } from '../internal/host-function.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../internal/node-validators.ts';
import { URLConstructor, fileURLFromResolvedPath, isNodeUrl } from '../internal/posix-file-url.ts';
import { CJS_CACHE_MISS, visibleModule } from './cjs-cache.ts';
import { compileCjsSource, registeredExtension } from './cjs.ts';
import { readDataUrl } from './data-url.ts';
import { ModuleLoadError } from './errors.ts';
import { hookedLoadingOver } from './hooked-loading-from-file.ts';
import type { HookedLoading, HookedLoadingSeams, createHookedLoading } from './hooked-loading.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { fileUrlToVfsPath } from './import-url.ts';
import { parseJsonModule } from './json-module.ts';
import {
  ERR_INVALID_URL,
  ERR_UNKNOWN_MODULE_FORMAT,
  ERR_UNSUPPORTED_ESM_URL_SCHEME,
  ERR_UNSUPPORTED_RESOLVE_REQUEST,
} from './module-url-errors.ts';
import { filenameToUrl, mainImporter } from './module-url.ts';
import type { CjsModule } from './registry.ts';
import {
  type ResolvedModule,
  isTextFile,
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
} from './resolved-module-read.ts';
import { withConditions } from './resolver-profile.ts';

const { SafeMap } = primordials;

/** The file's `sourceURL`. */
const NODE_FILE = 'node:internal/modules/customization_hooks';
// Before a program can replace them.
const globals = { Error, Map, Set, TypeError, WeakMap };
/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = () => ({
  ...globals,
  Buffer,
  NotImplementedError,
  HostFunction,
  WRAPPER,
  isAbsolute,
  joinPath,
  isLoaderBuiltin,
  dirname,
  resolve,
  getProcessCwd,
  invalidArgValue,
  nodeStartupOptions,
  ERR_INVALID_ARG_TYPE,
  nodeError,
  validators,
  URLConstructor,
  fileURLFromResolvedPath,
  isNodeUrl,
  CJS_CACHE_MISS,
  visibleModule,
  compileCjsSource,
  registeredExtension,
  ModuleLoadError,
  readDataUrl,
  refuseImportFormat,
  fileUrlToVfsPath,
  parseJsonModule,
  ERR_INVALID_URL,
  ERR_UNKNOWN_MODULE_FORMAT,
  ERR_UNSUPPORTED_ESM_URL_SCHEME,
  ERR_UNSUPPORTED_RESOLVE_REQUEST,
  filenameToUrl,
  mainImporter,
  isTextFile,
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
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
  /** Reads the file. A failure is not kept. */
  readonly loading: HookedLoading;
  /** The file `require`'s short way loads for a request, noted as in Node's `relativeResolveCache`. */
  read(parent: CjsModule, request: string, path: string): ResolvedModule;
  /** The load of {@link read}'s file threw. */
  forget(parent: CjsModule, request: string): void;
  /** {@link HookedLoading.remembers}, while the file is read. */
  remembers(parent: ModuleInstance, request: string): boolean;
  invalidate(id?: string): void;
}

export function createLoaderHooks(seams: HookedLoadingSeams): LoaderHooks {
  let loading: HookedLoading | undefined;
  const loadedBy = new SafeMap<string, string>();
  const keyOf = (parent: CjsModule, request: string) => `${parent.path}\0${request}`;
  return {
    get active() {
      return loading?.active === true;
    },
    get loading() {
      create ??= open();
      loading ??= create(seams, loadedBy, moduleParentOf);
      return loading;
    },
    read(parent, request, path) {
      const file = seams.resolver.readResolved(path);
      if (!(file.id in seams.Module._cache)) loadedBy.set(keyOf(parent, request), file.id);
      return file;
    },
    forget: (parent, request) => void loadedBy.delete(keyOf(parent, request)),
    remembers: (parent, request) => loading?.remembers(parent, request) === true,
    invalidate(id) {
      loading?.invalidate(id);
      if (id === undefined) loadedBy.clear();
      for (const [key, file] of loadedBy) if (file === id) loadedBy.delete(key);
    },
  };
}
