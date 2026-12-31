/**
 * Node's `node:module`: the `Module` function. One per loader generation, over that
 * loader's records (`module-loader/loader.ts` supplies the {@link ModuleBinding}); CJS
 * `module` objects inherit its `prototype`. `prototype.require` → `_load` → `_resolveFilename`
 * → … are Node's, in the file `module-hooks.js` (ADR-0708). A file's `require` goes by them once
 * one is replaced ({@link NodeModule.asked}); until then the loader's own short way gives the same.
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
  primordials,
} from '@riftydev/io';
import { createRequirePath } from '../internal/create-require-path.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { validators } from '../internal/node-validators.ts';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import {
  findSourceMap,
  getSourceMapsSupport,
  setSourceMapsSupport,
  sourceMapClass,
} from '../source-maps/index.ts';
import { createStripTypeScriptTypes } from '../typescript/strip-api.ts';
import pathModule from './path.ts';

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
}

/** What one loader generation supplies; Module's defaults reach the loader only through it. */
export interface ModuleBinding {
  /** `Module._cache` (`require.cache`); absent outside a loader. */
  readonly cache?: object;
  /** `Module._extensions` (`require.extensions`); absent outside a loader. */
  readonly extensions?: object;
  createRequire(from: string): RequireFn;
  /** Node's loading members, from their file (`hooked-loading.ts`): a call reads it. */
  loading(): LoadingMembers;
  /** Holds Node's `requireDepth`. */
  readonly stats?: { depth: number };
  /** Where `require` looks behind every `node_modules`. */
  readonly globalPaths?: readonly string[];
  /** Imports a main Node's `run_main` gives the ES module loader (`.mjs`, `"type": "module"`), else false. */
  importMain?(filename: string): boolean;
  /** `prototype._compile` itself (no wrapper frame: V8 keeps 10 frames). */
  compile(this: ModuleInstance, content: string, filename: string, format?: unknown): unknown;
  syncBuiltinESMExports(): void;
  /** `module.registerHooks()`'s chains. */
  registerHooks(hooks: unknown): object;
}

/** `Module._load`, `_resolveFilename`, `_findPath`, `_resolveLookupPaths`, `prototype.load`. */
export interface LoadingMembers {
  _load(
    request: string,
    parent?: ModuleInstance | null,
    isMain?: boolean,
    options?: unknown,
  ): unknown;
  _resolveFilename(
    request: string,
    parent?: ModuleInstance | null,
    isMain?: boolean,
    options?: unknown,
  ): string;
  _findPath(
    request: string,
    paths: readonly string[] | null,
    isMain?: boolean,
    conditions?: Iterable<string>,
  ): string | false;
  _resolveLookupPaths(request: string, parent?: ModuleInstance | null): string[] | null;
  load(this: ModuleInstance, filename: string): void;
  findPackageJSON(...args: unknown[]): string | undefined;
}

/** What {@link LoadingMembers} and the loader read of `Module`: a program may have replaced any. */
export interface ModuleTables extends Omit<LoadingMembers, 'load' | 'findPackageJSON'> {
  _cache: Record<string, ModuleInstance>;
  _pathCache: Record<string, string>;
  _extensions: Record<string, (module: ModuleInstance, filename: string) => void>;
  _nodeModulePaths(from: string): string[];
  runMain(main?: string): void;
  _preloadModules(requests: unknown): void;
}

export interface NodeModule {
  // biome-ignore lint/complexity/noBannedTypes: Node's Module is a constructor with statics.
  readonly Module: Function & { prototype: object } & Record<string, unknown> & ModuleTables;
  /** Whether loading for `parent` (none: the process's main) meets a replaced member. */
  asked(parent?: ModuleInstance): boolean;
  /** Node's `patched`: something was written to `Module.wrapper` or `Module.wrap`. */
  readonly patched: boolean;
  /** Whether a main not ES module by name goes by `_load`: a member replaced, or the wrapper written. */
  mainByLoad(): boolean;
  /** Starts the main program by the `Module.runMain` a preload put in place; false: none did. */
  runMain(main: string): boolean;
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

// Arrows: Node's `isBuiltin` and `flushCompileCache` are not constructible.
export const flushCompileCache = (): void => {
  // Node makes compile-cache flush failures quiet; rifty has no enabled cache.
};

export function getCompileCacheDir(): string | undefined {
  return undefined;
}

export const isBuiltin = (specifier: string): boolean => isNodeBuiltinSpecifier(specifier);

/** Node's off-thread loader hooks (deprecated for `registerHooks`): rifty has none. */
export function register(_specifier: unknown): never {
  throw new NotImplementedError(
    'module.register',
    'rifty has no hooks thread; module.registerHooks() runs hooks in the thread',
  );
}

/** The registry's builtin ids now (`Module.builtinModules` is a live view of it). */
export function builtinModules(): string[] {
  return listBuiltins();
}

/** The live list; once frozen or sealed, the list kept on the target then (proxy invariants). */
const builtinsOf = (target: string[]): string[] =>
  Object.isExtensible(target) ? listBuiltins() : target;
/** One per `Module`: freezing one generation's list leaves the others live. */
const builtinModulesView = (): string[] =>
  runtimeProxy([] as string[], {
    get: (target, prop) => Reflect.get(builtinsOf(target), prop),
    has: (target, prop) => prop in builtinsOf(target),
    ownKeys: (target) => Reflect.ownKeys(builtinsOf(target)),
    getOwnPropertyDescriptor: (target, prop) =>
      Reflect.getOwnPropertyDescriptor(builtinsOf(target), prop),
    preventExtensions(target) {
      if (Object.isExtensible(target)) Object.assign(target, listBuiltins());
      return Reflect.preventExtensions(target);
    },
  });

/** Node's own halves. */
export const WRAPPER = [
  '(function (exports, require, module, __filename, __dirname) { ',
  '\n});',
] as const;

const reflectApply = Reflect.apply;
const arrayPush = Array.prototype.push;

/** Node's `kFirstModuleParent`: written by `new Module` and `parent`'s setter, never a program's own key. */
const parents = new primordials.SafeWeakMap<object, unknown>();
/** The parent a module was made with or last given (`Require stack` walks it); undefined for any other value. */
export const moduleParentOf = (module: unknown): unknown => parents.get(module as object);
export function setModuleParent(module: object, parent: unknown): void {
  // A `WeakMap` takes a symbol for a key; no property, Node's slot included, can be set on one.
  if (typeof module === 'symbol')
    throw new primordials.TypeError("Cannot create property 'parent' on symbol");
  parents.set(module, parent);
}

const NO_LOADER = 'no loader registered — runtime-js worker bootstrap missing';

/** A builtin request as rifty's resolver takes it: Node's, or an embedder's own (`rifty:host`). */
export function isLoaderBuiltin(request: string): boolean {
  return request.startsWith('node:')
    ? isNodeBuiltinSpecifier(request)
    : isBuiltinSpecifier(request);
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
  // Named by a property key: a bundler renames a `function Module` declaration (ADR-0571).
  const M = {
    Module: function (this: ModuleInstance, id = '', parent?: ModuleInstance | null) {
      this.id = id;
      (this as { path?: string }).path = pathModule.dirname(id);
      // Node's `setOwnProperty`: defined over what the receiver has or inherits, not assigned.
      primordials.ObjectDefineProperty(this, 'exports', {
        __proto__: null,
        value: {},
        writable: true,
        enumerable: true,
        configurable: true,
      } as PropertyDescriptor);
      setModuleParent(this, parent);
      // Node `updateChildren`: any truthy `children`, through the primordial push.
      const siblings = parent?.children;
      if (siblings) reflectApply(arrayPush, siblings, [this]);
      this.filename = null;
      this.loaded = false;
      this.children = [];
    },
  }.Module as unknown as NodeModule['Module'];
  const proto = M.prototype as ModuleInstance & Record<string, unknown>;

  const requireDefault = function (this: ModuleInstance, id: string): unknown {
    validators.validateString(id, 'id');
    if (id === '') throw invalidArgValue('id', id, 'must be a non-empty string');
    const { stats } = binding;
    if (stats) stats.depth++;
    try {
      return M._load(id, this, false, undefined);
    } finally {
      if (stats) stats.depth--;
    }
  };
  /** Node's own, `length` included. */
  const late = <K extends keyof LoadingMembers>(name: K, length: number): LoadingMembers[K] =>
    Object.defineProperties(
      function (this: unknown, ...args: unknown[]) {
        return reflectApply(binding.loading()[name], this, args);
      },
      {
        name: { __proto__: null, value: name } as PropertyDescriptor,
        length: { __proto__: null, value: length } as PropertyDescriptor,
      },
    ) as LoadingMembers[K];
  const _load = late('_load', 3);
  const _resolveFilename = late('_resolveFilename', 4);
  const _findPath = late('_findPath', 3);
  const _resolveLookupPaths = late('_resolveLookupPaths', 2);
  const load = late('load', 1);

  // biome-ignore lint/complexity/useArrowFunction: Node's statics are constructible functions.
  const preloadModules = function (requests: unknown): void {
    if (!Array.isArray(requests)) return;
    const Module = M as unknown as new (id: string, parent: null) => ModuleInstance;
    isPreloading = true;
    const parent = new Module('internal/preload', null);
    parent.paths = M._nodeModulePaths('.');
    for (const request of requests) parent.require(request);
    isPreloading = false;
    mainRunner = M.runMain;
  };
  let isPreloading = false;

  proto.load = load;
  proto.require = requireDefault;
  proto._compile = binding.compile;
  // Node's are anonymous (`Module._load = function (…)`).
  for (const fn of [
    load,
    requireDefault,
    _load,
    _resolveFilename,
    _findPath,
    _resolveLookupPaths,
    preloadModules,
    binding.compile,
    nodeModulePaths,
  ])
    Object.defineProperty(fn, 'name', { __proto__: null, value: '' } as PropertyDescriptor);
  // Null-prototype descriptors: a `value` left on Object.prototype is not read (no-coi-process-state).
  Object.defineProperties(proto, {
    isPreloading: { __proto__: null, get: () => isPreloading } as PropertyDescriptor,
    constructor: { __proto__: null, get: () => M, configurable: false } as PropertyDescriptor,
    parent: {
      __proto__: null,
      get(this: unknown) {
        return moduleParentOf(this);
      },
      set(this: object, value: unknown) {
        setModuleParent(this, value);
      },
    } as PropertyDescriptor,
  });

  const runMain = function executeUserEntryPoint(
    main: string = globalThis.process.argv[1] as string,
  ) {
    if (binding.importMain?.(pathModule.resolve(main))) return;
    M._load(main, null, true, undefined);
  };
  // Node takes it behind the `-r` preloads, ahead of the `--import` modules.
  let mainRunner: ModuleTables['runMain'] = runMain;
  // Node 24.16.0's own-key order, less the members rifty does not implement.
  Object.assign(M, {
    ...(binding.cache && {
      _cache: binding.cache,
      _pathCache: Object.create(null),
      _extensions: binding.extensions,
    }),
    globalPaths: [...(binding.globalPaths ?? [])],
    isBuiltin,
    _findPath,
    _nodeModulePaths: nodeModulePaths,
    _resolveLookupPaths,
    _load,
    _resolveFilename,
    // biome-ignore lint/complexity/useArrowFunction: Node's statics are constructible functions.
    createRequire: function (from: string | URL): RequireFn {
      return binding.createRequire(createRequirePath(from));
    },
    _preloadModules: preloadModules,
    // biome-ignore lint/complexity/useArrowFunction: as `createRequire`.
    syncBuiltinESMExports: function (): void {
      binding.syncBuiltinESMExports();
    },
    Module: M,
    // biome-ignore lint/complexity/useArrowFunction: as `createRequire`.
    registerHooks: function (hooks: unknown): object {
      return binding.registerHooks(hooks);
    },
    builtinModules: builtinModulesView(),
    runMain,
    register,
    constants,
    enableCompileCache,
    findPackageJSON: late('findPackageJSON', 1),
    flushCompileCache,
    getCompileCacheDir,
    stripTypeScriptTypes: createStripTypeScriptTypes(),
    findSourceMap,
    SourceMap: sourceMapClass(),
    getSourceMapsSupport,
    setSourceMapsSupport,
  });
  // Node: any write to either, once, and every later module is compiled from `Module.wrap(text)`.
  let patched = false;
  const written =
    <A extends unknown[], R>(write: (...args: A) => R) =>
    (...args: A): R => {
      patched = true;
      return write(...args);
    };
  let wrapper: unknown = new Proxy([...WRAPPER], {
    set: written(Reflect.set),
    defineProperty: written(Reflect.defineProperty),
  });
  const own = M as unknown as { wrap(script: string): unknown; readonly wrapper: string[] };
  let wrap: unknown = (script: string) => own.wrapper[0] + script + own.wrapper[1];
  Object.defineProperties(M, {
    wrap: {
      __proto__: null,
      get: () => wrap,
      set: written((value) => {
        wrap = value;
      }),
    } as PropertyDescriptor,
    wrapper: {
      __proto__: null,
      get: () => wrapper,
      set: written((value) => {
        wrapper = value;
      }),
    } as PropertyDescriptor,
  });
  return {
    Module: M,
    get patched() {
      return patched;
    },
    asked: (parent) =>
      M._load !== _load ||
      M._resolveFilename !== _resolveFilename ||
      M._nodeModulePaths !== nodeModulePaths ||
      M._findPath !== _findPath ||
      M._resolveLookupPaths !== _resolveLookupPaths ||
      (parent !== undefined && parent.require !== requireDefault) ||
      (M.prototype as typeof proto).load !== load ||
      (M.prototype as typeof proto)._compile !== binding.compile,
    mainByLoad() {
      return patched || this.asked();
    },
    runMain(main) {
      if (mainRunner === runMain) return false;
      reflectApply(mainRunner, M, [main]);
      return true;
    },
  };
}

function noLoader(): never {
  throw new NotImplementedError('module', NO_LOADER);
}

/** Outside any loader generation: `createRequire` through the published impl, nothing else. */
const ambient = createNodeModule({
  createRequire(from) {
    const impl = readRuntimeGlobal('createRequireImpl');
    if (!impl) throw new NotImplementedError('module.createRequire', NO_LOADER);
    return impl(from) as RequireFn;
  },
  loading: noLoader,
  compile: function (this: ModuleInstance, _content: string, _filename: string, _format?: unknown) {
    return noLoader();
  },
  syncBuiltinESMExports: noLoader,
  registerHooks: noLoader,
});

type HookStep = (subject: string, context?: object) => object;
export interface ModuleHooksOptions {
  readonly resolve?: (specifier: string, context: object, nextResolve: HookStep) => object;
  readonly load?: (url: string, context: object, nextLoad: HookStep) => object;
}
export interface ModuleHooks extends ModuleHooksOptions {
  deregister(): void;
}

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
  registerHooks(hooks: ModuleHooksOptions): ModuleHooks;
  enableCompileCache: typeof enableCompileCache;
  flushCompileCache: typeof flushCompileCache;
  getCompileCacheDir: typeof getCompileCacheDir;
  findPackageJSON(specifier: string | URL, base?: string | URL): string | undefined;
  findSourceMap: typeof findSourceMap;
  SourceMap: ReturnType<typeof sourceMapClass>;
  getSourceMapsSupport: typeof getSourceMapsSupport;
  setSourceMapsSupport: typeof setSourceMapsSupport;
}

export const createRequire = ambient.Module.createRequire as (from: string | URL) => RequireFn;

/** The registered `node:module` (lazy: `groups/base.ts`). */
export const ambientModule = (): NodeModule['Module'] => ambient.Module;

export default ambient.Module as unknown as ModuleFunction;
