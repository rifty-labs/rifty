/**
 * Node's `node:module`: the `Module` function. One per loader generation, over that
 * loader's records (`module-loader/loader.ts` supplies the {@link ModuleBinding}); CJS
 * `module` objects inherit its `prototype`. Its defaults (`prototype.require` → `_load`
 * → `_resolveFilename`) are what a guest patches; the loader's `require` routes through
 * them once one differs ({@link NodeModule.hooked}).
 *
 * The registered builtin is the ambient one: `createRequire` delegates to the last
 * published loader (`__setCreateRequireImpl`), every other loader-bound member throws.
 * Node members rifty does not implement are absent, as before `Module` (a package detecting
 * one by presence keeps its fallback).
 */
import {
  NotImplementedError,
  isBuiltinSpecifier,
  isNodeBuiltinSpecifier,
  listBuiltins,
} from '@riftydev/io';
import { createRequirePath } from '../internal/create-require-path.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { validators } from '../internal/node-validators.ts';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import { NODE_PROCESS_IDENTITY } from './machine-identity.ts';
import pathModule from './path.ts';
import { publicNodeProcess } from './process-public.ts';
import { getProcessCwd } from './process.ts';

interface RequireFn {
  (id: string): unknown;
  resolve?(id: string): string;
  cache?: Record<string, unknown>;
}

/** The fields Node's `Module` code reads from a module. */
export interface ModuleInstance {
  id: string;
  filename: string | null;
  paths?: unknown;
  children?: unknown;
  loaded: boolean;
  exports: unknown;
  require(id: string): unknown;
  load(filename: string): void;
}

/** What one loader generation supplies; Module's defaults reach the loader only through it. */
export interface ModuleBinding {
  /** `Module._cache` (`require.cache`). */
  readonly cache: object;
  /** `Module._extensions` (`require.extensions`). */
  readonly extensions: object;
  createRequire(from: string): RequireFn;
  /** `_resolveFilename` past the builtin check. */
  resolveFilename(request: string, parent: ModuleInstance | undefined, options: unknown): string;
  /** `_load` past resolution: cached, builtin, or a fresh record of `filename`. */
  load(filename: string, parent: ModuleInstance | undefined): unknown;
  /** `prototype._compile` itself (no wrapper frame: V8 keeps 10 frames). */
  compile(this: ModuleInstance, content: string, filename: string, format?: unknown): unknown;
  /** `prototype.load` past the filename/paths writes: extension dispatch. */
  loadInto(module: ModuleInstance, filename: string): void;
  syncBuiltinESMExports(): void;
}

export interface NodeModule {
  // biome-ignore lint/complexity/noBannedTypes: Node's Module is a constructor with statics.
  readonly Module: Function & { prototype: object } & Record<string, unknown>;
  readonly defaultLoad: unknown;
  /** `Module` as guest code receives it: its search paths read from the process on first use. */
  exported(): NodeModule['Module'];
  /** A patched `require`/`_load`/`_resolveFilename`, or a replaced `_cache`/`_extensions`. */
  hooked(module: { readonly require?: unknown }): boolean;
  /** `Module._nodeModulePaths(dir)`; a patched one is a named gap (rifty searches its own chain). */
  lookupPaths(dir: string): string[];
}

/**
 * Wired up by the worker bootstrap (and the playground's dev-server adapter) so the
 * ambient module can delegate. Lives under `__rifty.createRequireImpl` in the owner
 * table (`internal/worker-globals.ts`).
 */
export function __setCreateRequireImpl(impl: (from: string) => RequireFn): void {
  publishRuntimeGlobal('createRequireImpl', impl);
}

export const constants = {
  compileCacheStatus: {
    FAILED: 0,
    ENABLED: 1,
    ALREADY_ENABLED: 2,
    DISABLED: 3,
  },
} as const;

export interface EnableCompileCacheResult {
  status: number;
  message?: string;
  directory?: string;
}

export function enableCompileCache(_cacheDir?: string): EnableCompileCacheResult {
  return {
    status: constants.compileCacheStatus.FAILED,
    message:
      'module compile cache is unavailable in rifty: browser V8 does not expose Node module code-cache persistence',
  };
}

export function flushCompileCache(): void {
  // Node makes compile-cache flush failures quiet; rifty has no enabled cache.
}

export function getCompileCacheDir(): string | undefined {
  return undefined;
}

export function isBuiltin(specifier: string): boolean {
  return isNodeBuiltinSpecifier(specifier);
}

/** Node's off-thread loader hooks (`--import` + `register`): rifty runs no customization hooks. */
export function register(_specifier: unknown): never {
  throw new NotImplementedError(
    'module.register',
    'rifty runs no module customization hooks (Node loader hooks)',
  );
}

/** Node's in-thread loader hooks: as `register`. */
export function registerHooks(_hooks: unknown): never {
  throw new NotImplementedError(
    'module.registerHooks',
    'rifty runs no module customization hooks (Node loader hooks)',
  );
}

/** Rifty never maps stack frames (no `--enable-source-maps`), so Node's reading is all off. */
function getSourceMapsSupport(): object {
  return Object.freeze({
    __proto__: null,
    enabled: false,
    nodeModules: false,
    generatedCode: false,
  });
}

/** Node caches maps only while source-map support is enabled: never, in rifty. */
function findSourceMap(_sourceURL: unknown): undefined {
  return undefined;
}

/** The registry's builtin ids now (`Module.builtinModules` is a live view of it). */
export function builtinModules(): string[] {
  return listBuiltins();
}

const builtinModulesView = runtimeProxy([] as string[], {
  get(_target, prop) {
    return (listBuiltins() as unknown as Record<string | symbol, unknown>)[prop];
  },
  has(_target, prop) {
    return prop in listBuiltins();
  },
  ownKeys: () => Reflect.ownKeys(listBuiltins()),
  getOwnPropertyDescriptor: (_target, prop) =>
    Reflect.getOwnPropertyDescriptor(listBuiltins(), prop),
});

const WRAPPER = ['(function (exports, require, module, __filename, __dirname) { ', '\n});'];
const wrapper = new Proxy(WRAPPER, {
  set: () => notHonoured('module.wrapper'),
  defineProperty: () => notHonoured('module.wrapper'),
  deleteProperty: () => notHonoured('module.wrapper'),
});
function wrap(script: string): string {
  return WRAPPER[0] + script + WRAPPER[1];
}

function notHonoured(name: string): never {
  throw new NotImplementedError(name, 'rifty compiles CommonJS with its own fixed wrapper');
}

const NO_LOADER = 'no loader registered — runtime-js worker bootstrap missing';

/** A builtin request as rifty's resolver takes it: Node's, or an embedder's own (`rifty:host`). */
export function isLoaderBuiltin(request: string): boolean {
  return request.startsWith('node:')
    ? isNodeBuiltinSpecifier(request)
    : isBuiltinSpecifier(request);
}

// Node keeps one flag per process: `--require` preloads and `_preloadModules` both set it.
let isPreloading = false;

/** Sets what `module.isPreloading` reads (no wrapper frame: V8 keeps 10); returns the earlier value. */
export function markPreloading(value: boolean): boolean {
  const outer = isPreloading;
  isPreloading = value;
  return outer;
}

/** Node `Module._nodeModulePaths` (POSIX). */
export function nodeModulePaths(from: string): string[] {
  const dir = pathModule.resolve(from);
  if (dir === '/') return ['/node_modules'];
  const paths: string[] = [];
  for (let end = dir.length; end > 0; end = dir.lastIndexOf('/', end - 1)) {
    const segment = dir.slice(dir.lastIndexOf('/', end - 1) + 1, end);
    if (segment !== 'node_modules') paths.push(`${dir.slice(0, end)}/node_modules`);
  }
  paths.push('/node_modules');
  return paths;
}

export function createNodeModule(binding: ModuleBinding): NodeModule {
  let modulePaths: string[] = [];

  // Named by a property key: a bundler renames a `function Module` declaration (ADR-0571).
  const M = {
    Module: function (this: ModuleInstance, id = '', parent?: ModuleInstance | null) {
      this.id = id;
      (this as { path?: string }).path = pathModule.dirname(id);
      this.exports = {};
      Object.defineProperty(this, 'parent', { value: parent, writable: true, configurable: true });
      const siblings = parent?.children;
      if (Array.isArray(siblings)) siblings.push(this);
      this.filename = null;
      this.loaded = false;
      this.children = [];
    },
  }.Module as unknown as NodeModule['Module'];
  const proto = M.prototype as ModuleInstance & Record<string, unknown>;

  const requireDefault = function (this: ModuleInstance, id: string): unknown {
    validators.validateString(id, 'id');
    if (id === '') throw invalidArgValue('id', id, 'must be a non-empty string');
    return (M._load as typeof loadDefault)(id, this, false);
  };
  // biome-ignore lint/complexity/useArrowFunction: Node's statics are constructible functions.
  const loadDefault = function (
    request: string,
    parent: ModuleInstance | undefined,
    isMain: boolean,
  ): unknown {
    if (isMain) {
      throw new NotImplementedError('module._load', 'rifty starts the main module itself');
    }
    // Node loads a `node:` request without `_resolveFilename`.
    if (typeof request === 'string' && request.startsWith('node:')) {
      return binding.load(request, parent);
    }
    if (M._cache !== binding.cache || M._extensions !== binding.extensions) {
      throw new NotImplementedError(
        M._cache !== binding.cache ? 'module._cache' : 'module._extensions',
        'a replaced Module table is not read by the rifty loader',
      );
    }
    const filename = (M._resolveFilename as typeof resolveDefault)(request, parent, isMain);
    return binding.load(filename, parent);
  };
  // biome-ignore lint/complexity/useArrowFunction: Node's statics are constructible functions.
  const resolveDefault = function (
    request: string,
    parent?: ModuleInstance,
    _isMain?: boolean,
    options?: unknown,
  ): string {
    validators.validateString(request, 'request');
    if (isLoaderBuiltin(request)) return request;
    return binding.resolveFilename(request, parent, options);
  };
  const protoLoad = function (this: ModuleInstance, filename: string): void {
    this.filename ??= filename;
    this.paths ??= lookupPaths(pathModule.dirname(filename));
    binding.loadInto(this, filename);
    this.loaded = true;
  };

  proto._compile = binding.compile;
  proto.load = protoLoad;
  proto.require = requireDefault;
  Object.defineProperties(proto, {
    constructor: { get: () => exported(), configurable: false },
    isPreloading: { get: () => isPreloading },
    parent: {
      get: () => undefined,
      set(this: object, value: unknown) {
        Object.defineProperty(this, 'parent', { value, writable: true, configurable: true });
      },
    },
  });

  function initPaths(): void {
    const proc = publicNodeProcess() as { env: Record<string, string | undefined> };
    const home = proc.env.HOME;
    const paths = [pathModule.resolve(NODE_PROCESS_IDENTITY.execPath, '..', '..', 'lib', 'node')];
    if (home) {
      paths.unshift(pathModule.resolve(home, '.node_libraries'));
      paths.unshift(pathModule.resolve(home, '.node_modules'));
    }
    const nodePath = proc.env.NODE_PATH;
    modulePaths = nodePath ? nodePath.split(':').filter(Boolean).concat(paths) : paths;
    M.globalPaths = modulePaths.slice();
  }

  // Node 24.16.0's own-key order, less the members rifty does not implement.
  Object.assign(M, {
    _cache: binding.cache,
    _extensions: binding.extensions,
    globalPaths: [],
    isBuiltin,
    _nodeModulePaths: nodeModulePaths,
    _resolveLookupPaths(request: string, parent?: ModuleInstance): string[] | null {
      if (isNodeBuiltinSpecifier(request)) return null;
      // Node: anything but `.`, `..`, `./…`, `../…` searches node_modules (absolute too).
      if (request[0] !== '.' || (request.length > 1 && request[1] !== '.' && request[1] !== '/')) {
        const own = parent?.paths;
        const paths = Array.isArray(own) && own.length > 0 ? [...own, ...modulePaths] : modulePaths;
        return paths.length > 0 ? paths : null;
      }
      return parent?.id && parent.filename ? [pathModule.dirname(parent.filename)] : ['.'];
    },
    _load: loadDefault,
    _resolveFilename: resolveDefault,
    createRequire(from: string | URL): RequireFn {
      return binding.createRequire(createRequirePath(from));
    },
    _initPaths: initPaths,
    _preloadModules(requests: unknown): void {
      if (!Array.isArray(requests)) return;
      const outer = markPreloading(true);
      try {
        const parent = new (M as unknown as new (id: string, p: null) => ModuleInstance)(
          'internal/preload',
          null,
        );
        parent.paths = lookupPaths(getProcessCwd());
        for (const request of requests) parent.require(request);
      } finally {
        markPreloading(outer);
      }
    },
    syncBuiltinESMExports(): void {
      binding.syncBuiltinESMExports();
    },
    Module: M,
    registerHooks,
    builtinModules: builtinModulesView,
    register,
    constants,
    enableCompileCache,
    flushCompileCache,
    getCompileCacheDir,
    findSourceMap,
    getSourceMapsSupport,
  });
  Object.defineProperties(M, {
    wrap: { get: () => wrap, set: () => notHonoured('module.wrap') },
    wrapper: { get: () => wrapper, set: () => notHonoured('module.wrapper') },
  });
  let pathsRead = false;
  function exported(): NodeModule['Module'] {
    // Node reads them at startup; a loader exists before its realm's process does.
    if (!pathsRead) initPaths();
    pathsRead = true;
    return M;
  }
  function lookupPaths(dir: string): string[] {
    if (M._nodeModulePaths !== nodeModulePaths) {
      throw new NotImplementedError(
        'module._nodeModulePaths',
        'a patched _nodeModulePaths is not searched: rifty resolves through its own node_modules chain',
      );
    }
    return nodeModulePaths(dir);
  }

  return {
    Module: M,
    defaultLoad: protoLoad,
    exported,
    lookupPaths,
    hooked: (module) =>
      module.require !== requireDefault ||
      M._load !== loadDefault ||
      M._resolveFilename !== resolveDefault ||
      M._cache !== binding.cache ||
      M._extensions !== binding.extensions,
  };
}

function noLoader(): never {
  throw new NotImplementedError('module', NO_LOADER);
}

/** Outside any loader generation: `createRequire` through the published impl, nothing else. */
const ambient = createNodeModule({
  cache: Object.create(null),
  extensions: Object.create(null),
  createRequire(from) {
    const impl = readRuntimeGlobal('createRequireImpl');
    if (!impl) throw new NotImplementedError('module.createRequire', NO_LOADER);
    return impl(from) as RequireFn;
  },
  resolveFilename: noLoader,
  load: noLoader,
  compile: function (this: ModuleInstance, _content: string, _filename: string, _format?: unknown) {
    return noLoader();
  },
  loadInto: noLoader,
  syncBuiltinESMExports: noLoader,
});

/** `Module` as the published `builtins/module` subpath types it: its public statics. */
export interface ModuleFunction {
  new (id?: string, parent?: ModuleInstance | null): ModuleInstance;
  readonly prototype: ModuleInstance;
  readonly Module: ModuleFunction;
  readonly builtinModules: string[];
  readonly constants: typeof constants;
  createRequire(from: string | URL): RequireFn;
  isBuiltin(specifier: string): boolean;
  syncBuiltinESMExports(): void;
  register: typeof register;
  registerHooks: typeof registerHooks;
  enableCompileCache: typeof enableCompileCache;
  flushCompileCache: typeof flushCompileCache;
  getCompileCacheDir: typeof getCompileCacheDir;
}

export const createRequire = ambient.Module.createRequire as (from: string | URL) => RequireFn;

/** The registered `node:module` (lazy: `groups/base.ts`). */
export const ambientModule = (): NodeModule['Module'] => ambient.exported();

export default ambient.Module as unknown as ModuleFunction;
