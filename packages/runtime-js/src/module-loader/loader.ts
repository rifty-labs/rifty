import { NotImplementedError, createHttpBuiltins, loadBuiltin } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { trackEntryEvaluation } from '../builtins/entry-unsettled-await.ts';
import { __setCreateRequireImpl } from '../builtins/module.ts';
import { nodeMainImports, publishMainModule, runEsmMain } from '../builtins/node-entry-main.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { loaderEnvironment } from '../internal/loader-environment.ts';
import { NODE_EVAL_CJS_BINDINGS, NODE_EVAL_IMPORT } from '../internal/node-process-globals.ts';
import { importSettled, importStarted, isSharedRealm } from '../internal/pending-imports.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { type BuiltinOverrides, setSameRealmLoader } from '../internal/same-realm-loader.ts';
import { CJS_CACHE_MISS, tryLoadCachedCjs } from './cjs-cache.ts';
import { createCjsInteropAuthority } from './cjs-interop-authority.ts';
import {
  type CjsExtensionHook,
  type CjsExtensions,
  type CjsRequire,
  compileCjsSource,
  createDynamicImport,
  createRequireParent,
  executeCjs,
  hasGuestHook,
  initialiseDetachedCjsRecord,
  rewriteCjsSource,
} from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { type EsmTransformPlan, renderEsmTransform, transformEsm } from './esm-ast.ts';
import { currentJob, hasEsmJob, requireCycleError } from './esm-job-state.ts';
import type { PreparedEsmTransform } from './esm-job-types.ts';
import { executeEsm, forgetRefusedRequires, isRefusedRequire, requireEsm } from './esm-job.ts';
import type { EsmTransformStore } from './esm-transform-store.ts';
import { unsettledTopLevelAwaitWarnings } from './esm-unsettled-report.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { createLoaderModule } from './module-binding.ts';
import type { NamespaceBox } from './namespace-box.ts';
import {
  type NodeEvalName,
  parsesAsJavaScriptScript,
  projectNodeEvalError,
} from './node-eval-error.ts';
import { type CjsModule, ModuleRegistry, createModuleRecord } from './registry.ts';
import { createRequireResolve } from './require-resolve.ts';
import {
  hasUnmappedExtension,
  isTypeScriptFile,
  nodeExtname,
  typeScriptFormat,
} from './resolved-module-read.ts';
import { detectJavaScriptKind, isBrokenEsModule } from './resolver-profile.ts';
import type { PathAliases, ResolvedModule } from './resolver.ts';
import { type Resolver, createResolver } from './resolver.ts';
import type { TwinSubstitution } from './twin-substitution.ts';
import { TypeScriptSources } from './typescript-source.ts';

export type { PathAliases } from './resolver.ts';

export interface ModuleLoaderOptions {
  /** Working directory used when the caller passes a relative `entry` to `import`/`require`. */
  readonly cwd?: string;
  /**
   * tsconfig-style path aliases (ADR-0066), e.g. `{ "@/*": "/workspace/src/*" }`.
   * Targets are absolute VFS path patterns; the host owns config discovery.
   * Absent = Node-faithful resolution (bare `@/foo` is `MODULE_NOT_FOUND`).
   */
  readonly paths?: PathAliases;
  /** Nearest tsconfig discovery; requires await preloadTsconfigPaths() first (ADR-0382). */
  readonly autoDiscoverTsconfigPaths?: boolean;
  /** Optional load-time native-package → twin redirect hook. */
  readonly twinSubstitution?: TwinSubstitution;
  /** Plans other realms made of the same source (`esm-transform-store.ts`, ADR-0631). */
  readonly esmTransformStore?: EsmTransformStore;
}

export interface ModuleLoader {
  /** Synchronous Node require, including fully synchronous plain-JS ESM graphs. */
  require(specifier: string, from?: string): unknown;
  /** Asynchronous import — works for both CJS and ESM. */
  import(specifier: string, from?: string): Promise<Record<string, unknown>>;
  /** Direct id-based loader (used by REPL and tests). */
  loadById(id: string, esm?: boolean): Promise<Record<string, unknown>>;
  /**
   * The coherent invalidation seam. Drops the module record, CJS import job,
   * id-keyed transform/AST caches, and resolver caches in lockstep, so a reload
   * re-resolves + re-transforms cleanly. No `id` wipes everything (the
   * `load-fixture` hot path uses this so loader + resolver survive editor saves);
   * an absolute `id` removes only that entry — the hook for HMR / per-file
   * updates. See {@link ModuleRegistry.invalidate} for the
   * single-entry-vs-dependency-graph contract (HMR callers MUST call THIS, not
   * `registry.invalidate`).
   */
  invalidate(id?: string): void;
  /**
   * WARNING: do NOT call `registry.invalidate(id)` for HMR — it drops only the
   * execution record, leaving import-job/transform/AST/resolver caches stale.
   * Use {@link ModuleLoader.invalidate} instead. Exposed for read access (e.g.
   * tests inspecting cached records).
   */
  readonly registry: ModuleRegistry;
  readonly resolver: Resolver;
}

const STUB_FROM_FILE_DEFAULT = '/__entry__';
// biome-ignore lint/security/noGlobalEval: exact unwrapped Node CLI eval seam.
const indirectEvalPrimordial = globalThis.eval;
const objectDefinePropertyPrimordial = Object.defineProperty;
const jsonParsePrimordial = JSON.parse;
const reflectApplyPrimordial = Reflect.apply;
const stringEndsWithPrimordial = String.prototype.endsWith;

export { projectNodeEvalError };

function stringEndsWith(value: string, suffix: string): boolean {
  return reflectApplyPrimordial(stringEndsWithPrimordial, value, [suffix]) as boolean;
}

export interface NodeEvalScriptRunner {
  readonly registry: ModuleRegistry;
  /** Its cache is the program's: `--require` preloads go through it. */
  readonly loader: ModuleLoader;
  run(source: string): unknown;
  /** The source as Node's `--input-type=module` (or ES module syntax) entry, `<cwd>/[eval1]`. */
  importModule(source: string): Promise<unknown>;
}

interface ModuleLoaderCore {
  readonly loader: ModuleLoader;
  runNodeEvalScript(source: string, name?: NodeEvalName, imports?: boolean): unknown;
  importNodeEvalModule(source: string): Promise<NamespaceBox>;
}

setSameRealmLoader(
  (store, cwd, overrides, childGlobal) =>
    createModuleLoaderCore(store, { cwd }, overrides, childGlobal).loader,
);

/**
 * Load a `node:`-prefixed builtin or throw `MODULE_NOT_FOUND`. Shared by sync
 * and async paths; deliberately returns raw CJS-shaped exports — the async path
 * materialises the record-owned namespace at the call site.
 */
function loadBuiltinOrThrow(id: string, overrides?: BuiltinOverrides): Record<string, unknown> {
  const builtin = overrides?.get(id) ?? loadBuiltin(id);
  if (!builtin) throw new ModuleLoadError('MODULE_NOT_FOUND', id, `Built-in '${id}' not found`);
  return builtin;
}

function installNodeEvalCjsBindings(
  moduleObject: CjsModule,
  require: CjsRequire,
  name: NodeEvalName,
): void {
  const values = {
    require,
    module: moduleObject,
    exports: moduleObject.exports,
    __filename: name,
    __dirname: '.',
  } satisfies Record<(typeof NODE_EVAL_CJS_BINDINGS)[number], unknown>;
  for (const key of NODE_EVAL_CJS_BINDINGS) {
    const value = values[key];
    objectDefinePropertyPrimordial(globalThis, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

const functionToken = /\bFunction\b/;

/** The format Node's `.js` handler names to `_compile`; undefined: by the text's syntax. */
function formatOf({ id, kind, packageType, typescript }: ResolvedModule): string | undefined {
  if (typescript) {
    if (kind === 'typescript') return kind;
    return kind === 'esm' ? 'module-typescript' : 'commonjs-typescript';
  }
  if (stringEndsWith(id, '.cjs')) return 'commonjs';
  if (stringEndsWith(id, '.mjs')) return 'module';
  if (!stringEndsWith(id, '.js')) return undefined;
  return packageType === 'commonjs' || packageType === 'module' ? packageType : undefined;
}

function createModuleLoaderCore(
  store: FsSync,
  opts: ModuleLoaderOptions = {},
  builtinOverrides?: BuiltinOverrides,
  childGlobal?: object,
): ModuleLoaderCore {
  // Resolution follows links; a module is its real path (Node without `--preserve-symlinks`).
  const vfs = linkView(store);
  const registry = new ModuleRegistry();
  // Node `Module._cache`, the object every `require.cache` is (null prototype).
  const cjsCache = Object.create(null) as Record<string, CjsModule>;
  let mainModule: CjsModule | undefined;
  // The claimed main's own file. Guest code can rewrite `module.filename`.
  let mainId: string | undefined;
  let mainEsm: string | undefined;
  let pendingMain: { readonly id: string; onMain(module: CjsModule): void } | undefined;
  // Node's replaceable `.js` translator publishes a CJS `require.cache`
  // projection even when the same file already has an independent ESM job.
  // Keeping that projection separate prevents import-first ESM records from
  // bypassing a later custom hook while preserving normal CJS cache identity.
  // Also `require`'s CommonJS instance of a file `import` reads as ESM (`besideImport`).
  const customJsRegistry = new ModuleRegistry();
  const defaultRequiredEsm = new Set<string>();
  let childProcessBuiltin: Record<string, unknown> | undefined;
  const cjsExtensions = Object.create(null) as CjsExtensions;
  const resolver = createResolver(vfs, opts, () => Object.keys(cjsExtensions));
  const http = createHttpBuiltins?.(loaderEnvironment());
  const loadBuiltinForLoader = (id: string): Record<string, unknown> => {
    if (id === 'node:child_process') {
      // Embedders such as the isolate replace the entire child_process surface.
      const source = loadBuiltinOrThrow(id, builtinOverrides);
      const own = groupHooks.childProcess;
      if (own === undefined || source !== own.module) return source;
      childProcessBuiltin ??= own.forLoader(
        (cwd, overrides, globals) =>
          createModuleLoaderCore(
            store,
            { ...opts, cwd },
            { get: (id) => overrides.get(id) ?? builtinOverrides?.get(id) },
            globals,
          ).loader,
      );
      return childProcessBuiltin;
    }
    if (id === 'node:module') return nodeModule.Module as unknown as Record<string, unknown>;
    const source = loadBuiltinOrThrow(id, builtinOverrides);
    return http && (id === 'node:http' || id === 'node:https') ? http(id, source) : source;
  };
  const cjsInterop = createCjsInteropAuthority({
    registry,
    // Node's one `Module._cache`: a hook's CommonJS module is what `import` gets too.
    cjsRecord: (id) => {
      const hooked = customJsRegistry.get(id);
      return hooked && cjsCache[id] === hooked ? hooked : (registry.get(id) ?? hooked);
    },
    resolver,
    loadBuiltin: loadBuiltinForLoader,
  });
  // Node's `.js` handler also takes a file of an unmapped extension (ESM by syntax detection).
  const viaJsHook = (id: string): boolean =>
    stringEndsWith(id, '.js') || isTypeScriptFile(id) || hasUnmappedExtension(id);
  const loadDefaultEsm = (resolved: ResolvedModule): unknown => {
    const value = requireEsm(typeScript.read(resolved, 'require'), { ...deps });
    defaultRequiredEsm.add(resolved.id);
    return value;
  };
  // Node `shouldUseESMLoader`: by name and package type alone.
  const takesEsmLoader = ({ id, kind, packageType }: ResolvedModule): boolean => {
    if (kind === 'wasm') return true;
    const format = typeScriptFormat(id, packageType);
    if (format !== null) return format === 'module';
    return packageType === 'module' ? !stringEndsWith(id, '.cjs') : stringEndsWith(id, '.mjs');
  };
  let detected: ResolvedModule | undefined;
  /** The startup main's `onEsm`, for the one its hook leaves as ES module text. */
  let refuseEsmMain: (() => void) | undefined;
  const typeScript = new TypeScriptSources();
  const nodeModule = createLoaderModule({
    vfs,
    resolver,
    registry,
    cache: cjsCache,
    extensions: cjsExtensions,
    detachedRequire: (from) => detachedRequire(from),
    loadBuiltin: loadBuiltinForLoader,
    deps: () => deps,
    loadMain: (file) => {
      const resolved = resolver.readResolved(file);
      pendingMain = { id: resolved.id, onMain: publishMainModule };
      try {
        // A main has its CommonJS record and its hook even for an ES module text: `_compile` imports it.
        if (resolved.kind === 'typescript')
          return executeCjs({ ...resolved, kind: 'cjs' }, { ...deps });
        return resolved.kind === 'esm'
          ? executeCjs({ ...resolved, kind: 'cjs' }, { ...deps, registry: customJsRegistry })
          : deps.loadSync(resolved);
      } finally {
        pendingMain = undefined;
      }
    },
    importMain: (file) => {
      let main: ResolvedModule;
      try {
        main = resolver.resolve(file, { fromFile: file, esm: false, main: true });
      } catch {
        return false; // `_load` reports it.
      }
      if (!takesEsmLoader(main)) return false;
      void runEsmMain(() => importMain(() => main, publishMainModule));
      return true;
    },
    importCompiledMain: (module, compiled) => {
      if (module !== mainModule) return false;
      mainModule = undefined;
      publishMainModule(undefined);
      // Node imports the file anew: a CommonJS one is this record, already run.
      const { id } = compiled;
      const read = () => {
        let main = resolver.resolve(id, { fromFile: id, esm: true });
        // Node strips a `.ts` itself, whatever hook read it. It has no format for the other two.
        main = typeScript.read(main, 'import');
        if (stringEndsWith(id, '.tsx') || stringEndsWith(id, '.jsx'))
          main = { ...main, kind: 'unknown' };
        if (main.kind === 'esm') {
          // The ES module takes the name from the CommonJS record, `Module._cache` keeps that one.
          if (registry.get(id)?.kind !== 'esm') registry.invalidate(id);
          cjsInterop.invalidate(id);
        }
        return main;
      };
      // Once the record's own load has ended: an entry's import job reads it there.
      const load = () => {
        // Node's load cache answers for one the preload has run, before its resolver refuses.
        if (!defaultRequiredEsm.has(id)) refuseEsmMain?.();
        return importMain(read, publishMainModule);
      };
      void Promise.resolve().then(() => runEsmMain(load));
      return true;
    },
    readTypeScript: (source, id, format) => {
      const kind = format === 'module-typescript' ? 'esm' : 'cjs';
      return typeScript.read(
        {
          id,
          source,
          kind: format === 'typescript' ? format : kind,
          typescript: true,
          packageRoot: null,
        },
        'require',
      );
    },
    isEsmText: (text, module) => {
      const known = detected?.source === text ? detected.kind : undefined;
      detected = undefined;
      if ((known ?? detectJavaScriptKind(undefined, text, true)) === 'esm') return true;
      // Broken past its module syntax. `import` goes by the text for `.js` and no extension only.
      if (module !== mainModule || mainId === undefined) return false;
      return !['.js', ''].includes(nodeExtname(mainId)) && isBrokenEsModule(text);
    },
    syncBuiltinESMExports: () => cjsInterop.syncBuiltinExports(),
  });
  let pendingResolved: ResolvedModule | undefined;
  const consumePendingResolved = (filename: string): ResolvedModule => {
    if (pendingResolved?.id === filename) {
      const hit = pendingResolved;
      pendingResolved = undefined;
      return hit;
    }
    return readResolvedById(filename);
  };
  // Only synchronous require has just read the original file. Import edges can
  // be preloaded, custom projections change kind, and twins can redirect again.
  const stagePendingResolved = (resolved: ResolvedModule) => {
    if (!resolved.twinCandidate) pendingResolved = resolved;
  };
  const defaultJsExtension: CjsExtensionHook = (module, filename) => {
    const resolved = consumePendingResolved(filename);
    // An `import` that read the file as CommonJS holds this record (extensionless, `"type": "commonjs"`).
    // A main with an extension is its hook's: `_compile` imports it.
    const hookedMain = module === mainModule && nodeExtname(filename) !== '';
    if (resolved.kind === 'esm' && !hookedMain && registry.get(filename) === module) {
      throw requireCycleError(filename);
    }
    const source =
      module === mainModule && filename === mainId
        ? resolver.mainSource?.(filename, resolved.packageRoot)
        : undefined;
    const text = source ?? resolved.source;
    const format = formatOf(resolved);
    // The read has looked for ES module syntax where nothing names the format: no second parse.
    const looked = format === undefined && viaJsHook(filename);
    detected = looked ? { ...resolved, source: text } : undefined;
    module._compile(text, filename, format);
  };
  const defaultJsonExtension: CjsExtensionHook = (module, filename) => {
    module.exports = jsonParsePrimordial(consumePendingResolved(filename).source) as Record<
      string,
      unknown
    >;
  };
  cjsExtensions['.js'] = defaultJsExtension;
  // Node compiles a `.ts` that `import` read itself, past `require.extensions` and `_compile`; the
  // process's CommonJS main goes through them.
  const importedCjsDeps = ({ id, source }: ResolvedModule) => {
    if (!isTypeScriptFile(id) || pendingMain?.id === id) return { ...deps };
    const compile: CjsExtensionHook = (module, filename) => {
      compileCjsSource(module, source, filename, deps);
    };
    return { ...deps, extensions: Object.assign(Object.create(null), { '.js': compile }) };
  };
  cjsExtensions['.json'] = defaultJsonExtension;
  cjsExtensions['.node'] = (_module, filename) => {
    throw new NotImplementedError(
      'module-loader.native-addon',
      `cannot load native addon ${filename} in the browser runtime`,
    );
  };
  const cwd = opts.cwd ?? STUB_FROM_FILE_DEFAULT;
  // ESM AST cache: `transformEsm` (acorn parse + guard + walk) is the heaviest
  // per-module CPU step. Cache by id but validate the transformed JS text, so a
  // changed TS source at the same path cannot reuse a stale AST.
  const esmAstCache = new Map<
    string,
    { readonly source: string; readonly prepared: PreparedEsmTransform }
  >();
  const transformStore = opts.esmTransformStore;
  const cachedTransformEsm = (source: string, id: string): PreparedEsmTransform => {
    const hit = esmAstCache.get(id);
    if (hit?.source === source) return hit.prepared;
    const markTopLevelAwaits = !isSharedRealm();
    const stored = transformStore?.get(id, source, markTopLevelAwaits);
    let prepared: PreparedEsmTransform | undefined;
    if (stored !== undefined) {
      try {
        const transformed = renderEsmTransform(source, stored.plan);
        prepared = { transformed, functionHelper: stored.functionHelper };
      } catch {
        // A stored plan that does not render over this source is a miss.
      }
    }
    if (prepared === undefined) {
      let functionHelper = '';
      let plan: EsmTransformPlan | undefined;
      const transformed = transformEsm(
        source,
        id,
        markTopLevelAwaits,
        (program, helperNames) => {
          functionHelper = helperNames.sameLength('Function'.length);
          if (!functionToken.test(source)) return [];
          return collectRoutingEdits(program, {
            functionConstructor: functionHelper,
            sloppy: false,
          });
        },
        transformStore &&
          ((planned) => {
            plan = planned;
          }),
      );
      prepared = { transformed, functionHelper };
      if (plan !== undefined)
        transformStore?.put(id, source, markTopLevelAwaits, { plan, functionHelper });
    }
    esmAstCache.set(id, { source, prepared });
    return prepared;
  };

  // Node's load cache answers an `import` before the file's format: the ES module a
  // `require(esm)` made, or refused with ERR_REQUIRE_ASYNC_MODULE (Node keeps its job),
  // serves every later import of a file `import` reads otherwise.
  const resolveModule = (specifier: string, fromFile: string, esm: boolean): ResolvedModule => {
    const found = resolver.resolve(specifier, { fromFile, esm });
    const resolved = esm ? typeScript.read(found, 'import') : found;
    if (!esm || resolved.kind === 'esm' || resolved.kind === 'builtin') return resolved;
    const record = registry.get(resolved.id);
    if (record !== undefined && hasEsmJob(record)) return { ...resolved, kind: 'esm' };
    if (!isRefusedRequire(registry, resolved.id)) return resolved;
    // No job left: `require`'s read is the ES module's source.
    const required = resolver.readResolved(resolved.id);
    return required.kind === 'esm' ? required : resolved;
  };

  const deps = {
    registry,
    resolver,
    childGlobal,
    extensions: cjsExtensions,
    defaultJsExtension,
    defaultJsonExtension,
    makeRequire,
    cjsCache,
    // Node's `new Module`: the current `Module.prototype`, `Object.prototype` when not an object.
    get modulePrototype(): object {
      const proto: unknown = nodeModule.Module.prototype;
      return (typeof proto === 'object' && proto !== null) || typeof proto === 'function'
        ? proto
        : Object.prototype;
    },
    prepareEsmTransform: cachedTransformEsm,
    staticImportNames: cjsInterop.staticImportNames,
    resolve(specifier: string, fromFile: string, esm: boolean): ResolvedModule {
      return resolveModule(specifier, fromFile, esm);
    },
    isNodeMain: (id: string): boolean => id === mainEsm,
    claimMain(id: string): ((module: CjsModule) => void) | undefined {
      const claim = pendingMain;
      if (claim?.id !== id) return undefined;
      pendingMain = undefined;
      // Node Module._load(isMain): process.mainModule, then `id` '.'.
      return (module) => {
        mainModule = module;
        mainId = id;
        (module as { id: string }).id = '.';
        claim.onMain(module);
      };
    },
    loadSync(found: ResolvedModule, parent?: CjsModule): unknown {
      if (found.kind === 'builtin') {
        return loadBuiltinForLoader(found.id);
      }
      let resolved = found;
      if (found.kind === 'typescript') {
        // Its text may be an ES module to `import`, which strips it itself.
        resolved =
          !defaultRequiredEsm.has(found.id) && hasGuestHook(found.id, deps)
            ? { ...found, kind: 'cjs', besideImport: true }
            : { ...found, kind: typeScript.read(found, 'require').kind };
      }
      // Node's `require.extensions` owns dispatch before package-type or syntax
      // detection. Only the loader's default `.js` hook enters ESM; a caller's
      // hook receives even `type:module` / ESM-syntax files of its suffix.
      if (
        resolved.kind === 'esm' &&
        (customJsRegistry.has(resolved.id) ||
          (!defaultRequiredEsm.has(resolved.id) && hasGuestHook(resolved.id, deps)))
      ) {
        return executeCjs(
          { ...resolved, kind: 'cjs' },
          { ...deps, registry: customJsRegistry },
          parent,
        );
      }
      if (resolved.kind === 'esm') {
        return loadDefaultEsm(resolved);
      }
      // Its `import` is an ES module job of the primary registry; this is the CJS projection.
      const beside = resolved.besideImport || registry.get(resolved.id)?.kind === 'esm';
      const target = beside ? customJsRegistry : registry;
      // The handler names a `.ts` without a package type `'typescript'`, whatever its text turned out to be.
      return executeCjs(resolved, { ...deps, registry: target }, parent, () =>
        stagePendingResolved(found),
      );
    },
    loadSyncForImport(resolved: ResolvedModule): Record<string, unknown> {
      return cjsInterop.loadSyncForImport(resolved, () =>
        executeCjs(resolved, importedCjsDeps(resolved)),
      );
    },
    primeSyncImport(resolved: ResolvedModule): Record<string, unknown> {
      return cjsInterop.primeSyncImport(resolved);
    },
    async loadAsync(id: string): Promise<NamespaceBox> {
      if (id.startsWith('node:')) {
        return cjsInterop.importBuiltin(id);
      }
      const job = cjsInterop.importJob(id);
      if (job) return job;
      // Drop the SECOND resolve+read+scope-walk: carry the already-resolved
      // module (perf #14). The id-only path stays for direct id callers
      // (cjs/interop), which never hold a ResolvedModule.
      // As `import` resolves: ESM syntax detection on with or without `require(esm)`.
      return deps.loadAsyncResolved(readResolvedById(id, true));
    },
    // Async load of an ALREADY-RESOLVED module — skips re-resolving (perf #14).
    // ESM job ownership below supplies deduplication and cycle handling.
    async loadAsyncResolved(found: ResolvedModule): Promise<NamespaceBox> {
      const resolved = typeScript.read(found, 'import');
      // A `node:` builtin reaches here when an ESM module statically imports it
      // (the preload carries the resolved `{kind:'builtin'}` record). Mirror the
      // id-path's `node:` short-circuit — builtins have no source to execute.
      if (resolved.kind === 'builtin') {
        return cjsInterop.importBuiltin(resolved.id);
      }
      refuseImportFormat(resolved);
      if (resolved.kind === 'esm') {
        return executeEsm(resolved, { ...deps });
      }
      return cjsInterop.importCjs(resolved, () => executeCjs(resolved, importedCjsDeps(resolved)));
    },
  };

  function readResolvedById(id: string, esm = false): ResolvedModule {
    if (id.startsWith('node:')) {
      return { id, kind: 'builtin', source: '', packageRoot: null };
    }
    // Re-resolve via the id itself as both specifier and fromFile so the
    // absolute path matches.
    return resolveModule(id, id, esm);
  }

  function makeRequire(from: string, parent?: CjsModule): CjsRequire {
    // Keep cache check inline here (no extra wrapper frame) so V8's 10-frame
    // stackTraceLimit retains the caller frame on uncaught errors in required modules.
    const req = ((specifier: string): unknown => {
      const target = resolver.resolvePath(specifier, { fromFile: from, esm: false });
      if (target.kind === 'builtin') return loadBuiltinForLoader(target.id);
      if (target.canonical && pendingMain?.id !== target.path) {
        const cached = tryLoadCachedCjs(target.path, registry, cjsCache, parent);
        if (cached !== CJS_CACHE_MISS) return cached;
      }
      return deps.loadSync(resolver.readResolved(target.path), parent);
    }) as CjsRequire;
    req.resolve = createRequireResolve(resolver, from, parent);
    // Node makeRequireFunction: `require.main` is process.mainModule at creation.
    req.main = mainModule;
    req.extensions = cjsExtensions;
    req.cache = cjsCache;
    return req;
  }

  const detachedRequire = (from: string) => makeRequire(from, createRequireParent(from, deps));
  if (builtinOverrides === undefined) __setCreateRequireImpl(detachedRequire);

  const loader: ModuleLoader = {
    require(specifier, from = cwd) {
      const target = resolver.resolvePath(specifier, { fromFile: from, esm: false });
      if (target.kind === 'builtin') return loadBuiltinForLoader(target.id);
      if (target.canonical && pendingMain?.id !== target.path) {
        const cached = tryLoadCachedCjs(target.path, registry, cjsCache);
        if (cached !== CJS_CACHE_MISS) return cached;
      }
      return deps.loadSync(resolver.readResolved(target.path));
    },
    async import(specifier, from = cwd) {
      importStarted();
      try {
        const resolved = resolveModule(specifier, from, true);
        return (await deps.loadAsyncResolved(resolved)).namespace;
      } finally {
        importSettled();
      }
    },
    loadById(id, esm = false) {
      const resolved = resolveModule(id, id, esm);
      return deps.loadAsyncResolved(resolved).then((box) => box.namespace);
    },
    invalidate(id) {
      registry.invalidate(id);
      customJsRegistry.invalidate(id);
      forgetRefusedRequires(registry, id);
      // Keep derived caches + future import-job lookup coherent with records.
      // Already-returned job promises retain their captured generation.
      if (id === undefined) {
        for (const key of Object.keys(cjsCache)) delete cjsCache[key];
        typeScript.forget();
        esmAstCache.clear();
        defaultRequiredEsm.clear();
      } else {
        delete cjsCache[id];
        typeScript.forget(id);
        esmAstCache.delete(id);
        defaultRequiredEsm.delete(id);
      }
      cjsInterop.invalidate(id);
      // Resolver caches (package.json parses #5 + resolution memo #15) are
      // input-keyed and cannot be pruned by module id, so ANY invalidate —
      // full OR targeted — clears them whole. A stale package.json (load-fixture
      // reload) or a stale resolution would silently mis-classify / mis-route a
      // module.
      resolver.clearCaches();
    },
    registry,
    resolver,
  };

  // ADR-0594: an ES module entry still evaluating when the loop drained ends with Node's
  // warnings and 13; the entry is a pending import until it settles, as before.
  const trackEsmEntry = (resolved: ResolvedModule) =>
    trackEntryEvaluation(() => {
      const record = registry.get(resolved.id);
      const job = record === undefined ? undefined : currentJob(record, deps);
      return job === undefined ? '' : unsettledTopLevelAwaitWarnings(job, deps);
    });
  function importMain(
    resolve: () => ResolvedModule,
    onMain: (module: CjsModule) => void,
    onEsm?: () => void,
  ): Promise<NamespaceBox> {
    importStarted();
    try {
      const main = resolve();
      const resolved = typeScript.read(main, main.kind === 'esm' ? 'import' : 'require');
      // Claimed synchronously by the CJS execution; an ES module entry never is.
      pendingMain = { id: resolved.id, onMain };
      if (resolved.kind === 'esm') {
        mainEsm = resolved.id;
        onEsm?.();
      }
      const loaded = deps.loadAsyncResolved(resolved);
      pendingMain = undefined;
      if (resolved.kind === 'esm') {
        const settled = trackEsmEntry(resolved);
        // Node imports an ES module entry with `import()`: its namespace's `then` export runs
        // once, a throw there is an unhandled rejection; nothing waits on it (`namespace-box.ts`).
        void loaded.then((box) => {
          settled();
          return box.namespace;
        }, settled);
      }
      return loaded.finally(importSettled);
    } catch (error) {
      pendingMain = undefined;
      importSettled();
      throw error;
    }
  }
  nodeMainImports.set(loader, (specifier, from, onMain, onEsm) => {
    refuseEsmMain = onEsm;
    return importMain(
      () => {
        const main = resolver.resolve(specifier, { fromFile: from, esm: true, main: true });
        // An ES module `.js` or extensionless main goes past its hook (compat `require.extensions`).
        // One of an unknown extension the preload has run is refused, not run again.
        const asked =
          main.typescript || (main.kind === 'unknown' && !defaultRequiredEsm.has(main.id));
        return asked && !takesEsmLoader(main) && hasGuestHook(main.id, deps)
          ? { ...main, kind: 'cjs', typescript: false }
          : main;
      },
      onMain,
      onEsm,
    );
  });

  return {
    loader,
    runNodeEvalScript(source, name = '[eval]', imports = false) {
      const filename = joinPath(cwd, name);
      const record = createModuleRecord(name, 'cjs');
      const moduleObject = initialiseDetachedCjsRecord(record, deps, filename);
      const require = makeRequire(filename, moduleObject);
      installNodeEvalCjsBindings(moduleObject, require, name);
      let text = source;
      // Only a script has `import()` to run: the rest is V8's syntax error.
      if (imports && parsesAsJavaScriptScript(source)) {
        text = rewriteCjsSource(source, filename, NODE_EVAL_IMPORT);
        if (text !== source)
          objectDefinePropertyPrimordial(globalThis, NODE_EVAL_IMPORT, {
            value: createDynamicImport(filename, deps),
            configurable: true,
          });
      }
      return reflectApplyPrimordial(indirectEvalPrimordial, globalThis, [
        `${text}\n//# sourceURL=${name}`,
      ]);
    },
    importNodeEvalModule(source) {
      importStarted();
      // Not the process's main: `import.meta.main` is false, as Node's.
      const resolved: ResolvedModule = {
        id: joinPath(cwd, '[eval1]'),
        // Node resolves the name against the directory's URL: its brackets stay.
        url: `${fileURLFromResolvedPath(joinPath(cwd, '-')).href.slice(0, -1)}[eval1]`,
        kind: 'esm',
        source: source.replace(/^#!.*/, ''),
        packageRoot: null,
      };
      const loaded = deps.loadAsyncResolved(resolved);
      const settled = trackEsmEntry(resolved);
      void loaded.then(settled, settled);
      return loaded.finally(importSettled);
    },
  };
}

export function createModuleLoader(vfs: FsSync, opts: ModuleLoaderOptions = {}): ModuleLoader {
  return createModuleLoaderCore(vfs, opts).loader;
}

/** Internal toolchain seam: bind selected builtin facades to one loader generation. */
export function createModuleLoaderWithBuiltinOverrides(
  vfs: FsSync,
  opts: ModuleLoaderOptions,
  builtinOverrides: ReadonlyMap<string, Record<string, unknown>>,
): ModuleLoader {
  return createModuleLoaderCore(vfs, opts, builtinOverrides).loader;
}

/** Package-internal Node CLI eval seam; intentionally absent from `module-loader/index.ts`. */
export function createNodeEvalScriptRunner(opts: {
  readonly vfs: FsSync;
  readonly cwd: string;
  readonly name?: NodeEvalName;
  /** `import()` in the source loads through this loader; else it is the host's own. */
  readonly imports?: boolean;
  readonly twinSubstitution?: TwinSubstitution;
}): NodeEvalScriptRunner {
  const core = createModuleLoaderCore(opts.vfs, {
    cwd: opts.cwd,
    ...(opts.twinSubstitution === undefined ? {} : { twinSubstitution: opts.twinSubstitution }),
  });
  return {
    registry: core.loader.registry,
    loader: core.loader,
    run: (source) => core.runNodeEvalScript(source, opts.name, opts.imports),
    importModule: (source) => core.importNodeEvalModule(source),
  };
}
