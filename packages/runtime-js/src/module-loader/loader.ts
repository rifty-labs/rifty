import { NotImplementedError, createHttpBuiltins, loadBuiltin } from '@riftydev/io';
import { closeTurn, openTurn, runTurn } from '@riftydev/io/internal';
import type { FsSync } from '@riftydev/vfs';
import { joinPath, linkView } from '@riftydev/vfs/internal';
import { trackEntryEvaluation } from '../builtins/entry-unsettled-await.ts';
import { __setCreateRequireImpl } from '../builtins/module.ts';
import { nodeMainImports, publishMainModule, runEsmMain } from '../builtins/node-entry-main.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { nameEvalScript } from '../internal/error-stack-hook.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { loaderEnvironment } from '../internal/loader-environment.ts';
import { NODE_EVAL_IMPORT } from '../internal/node-process-globals.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { importSettled, importStarted } from '../internal/pending-imports.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { type BuiltinOverrides, setSameRealmLoader } from '../internal/same-realm-loader.ts';
import { callNoting } from '../internal/throw-place.ts';
import { CJS_CACHE_MISS, tryLoadCachedCjs } from './cjs-cache.ts';
import { createCjsInteropAuthority } from './cjs-interop-authority.ts';
import type { CjsAnalysis } from './cjs-source-rewrite.ts';
import {
  type CjsExtensionHook,
  type CjsExtensions,
  type CjsRequire,
  createDynamicImport,
  createRequireParent,
  executeCjs,
  hasGuestHook,
  initialiseDetachedCjsRecord,
  rewriteCjsSource,
} from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { currentJob, hasEsmJob, requireCycleError } from './esm-job-state.ts';
import { executeEsm, forgetRefusedRequires, isRefusedRequire, requireEsm } from './esm-job.ts';
import { createEsmTransformCache } from './esm-transform-cache.ts';
import { unsettledTopLevelAwaitWarnings } from './esm-unsettled-report.ts';
import { createLoaderHooks } from './hooked-loading-file.ts';
import type { HookedLoadingSeams } from './hooked-loading.ts';
import { importAttributesOf } from './import-attributes.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import type {
  ModuleLoader,
  ModuleLoaderCore,
  ModuleLoaderOptions,
  NodeEvalScriptRunner,
} from './loader-types.ts';
import {
  type MainClaim,
  esmMainOf,
  importedMain,
  importsEveryMain,
  isEsmMain,
  mainAt,
  mainByUrl,
  markMain,
  readMain,
  requiredMain,
} from './main-routing.ts';
import { createLoaderModule } from './module-binding.ts';
import type { ImportAttributes } from './module-hooks.ts';
import { filenameToUrl, moduleUrl } from './module-url.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import { installNodeEvalCjsBindings } from './node-eval-cjs-bindings.ts';
import { type NodeEvalName, projectNodeEvalError } from './node-eval-error.ts';
import { type CjsModule, ModuleRegistry, createModuleRecord } from './registry.ts';
import { type RequireResolveSeams, createAsked, createRequireResolve } from './require-resolve.ts';
import {
  type ModuleAnalysisLookup,
  formatOf,
  hasUnmappedExtension,
  isTextFile,
  isTypeScriptFile,
  moduleKey,
  nodeExtname,
  safeEndsWith,
} from './resolved-module-read.ts';
import { detectJavaScriptKind, isBrokenEsModule } from './resolver-profile.ts';
import { type ResolvedModule, createResolver } from './resolver.ts';
import { rewriteScript } from './script-rewrite.ts';
import type { TwinSubstitution } from './twin-substitution.ts';
import {
  compiledTypeScript,
  importedTypeScriptDeps,
  requiredTypeScript,
} from './typescript-routes.ts';
import { TypeScriptSources } from './typescript-source.ts';

export type { ModuleLoader, ModuleLoaderOptions, NodeEvalScriptRunner } from './loader-types.ts';
export type { PathAliases } from './resolver.ts';

const STUB_FROM_FILE_DEFAULT = '/__entry__';
// biome-ignore lint/security/noGlobalEval: exact unwrapped Node CLI eval seam.
const indirectEvalPrimordial = globalThis.eval;
const objectDefinePropertyPrimordial = Object.defineProperty;
const objectHasOwnPrimordial = Object.hasOwn;
const jsonParsePrimordial = JSON.parse;

export { projectNodeEvalError };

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

function createModuleLoaderCore(
  store: FsSync,
  opts: ModuleLoaderOptions = {},
  builtinOverrides?: BuiltinOverrides,
  childGlobal?: object,
): ModuleLoaderCore {
  // Resolution follows links; a module is its real path (Node without `--preserve-symlinks`).
  const vfs = linkView(store);
  const registry = new ModuleRegistry();
  /** Node reads `Module._cache` and `_extensions` anew each time: a program may replace them. */
  const cjsCache = () => nodeModule.Module._cache as Record<string, CjsModule>;
  let mainModule: CjsModule | undefined;
  // Node's mark on the record itself: it stays when an ES module takes `process.mainModule` away.
  let markedMain: CjsModule | undefined;
  // The claimed main's own file. Guest code can rewrite `module.filename`.
  let mainId: string | undefined;
  let mainEsm: string | undefined;
  let pendingMain: MainClaim | undefined;
  // Node's replaceable `.js` translator publishes a CJS `require.cache`
  // projection even when the same file already has an independent ESM job.
  // Keeping that projection separate prevents import-first ESM records from
  // bypassing a later custom hook while preserving normal CJS cache identity.
  // Also `require`'s CommonJS instance of a file `import` reads as ESM (`besideImport`).
  const customJsRegistry = new ModuleRegistry();
  const defaultRequiredEsm = new Set<string>();
  let childProcessBuiltin: Record<string, unknown> | undefined;
  const resolver = createResolver(vfs, opts, () => Object.keys(deps.extensions));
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
      const custom = customJsRegistry.get(id);
      return custom && cjsCache()[id] === custom ? custom : (registry.get(id) ?? custom);
    },
    resolver,
    loadBuiltin: loadBuiltinForLoader,
    reexport: (specifier, from) =>
      from.hooked === undefined ? undefined : hooks.loading.reexport(specifier, from),
  });
  // Node's `.js` handler also takes a file of an unmapped extension (ESM by syntax detection).
  const viaJsHook = (id: string): boolean =>
    safeEndsWith(id, '.js') || isTypeScriptFile(id) || hasUnmappedExtension(id);
  const typeScript = new TypeScriptSources();
  const loadDefaultEsm = (resolved: ResolvedModule): unknown => {
    const value = requireEsm(typeScript.read(resolved, 'require'), { ...deps });
    defaultRequiredEsm.add(resolved.id);
    return value;
  };
  const isLoaded = (id: string) =>
    id in cjsCache() || defaultRequiredEsm.has(id) || hasEsmJob(registry, id);
  /** Node's load cache, an ES module `require`d before included. */
  const required = (filename: string, parent?: CjsModule): unknown => {
    const cached = tryLoadCachedCjs(filename, registry, cjsCache(), parent);
    if (cached !== CJS_CACHE_MISS || !defaultRequiredEsm.has(filename)) return cached;
    return loadDefaultEsm({ id: filename, kind: 'esm', source: '', packageRoot: null });
  };
  let detected: ResolvedModule | undefined;
  const hooks = createLoaderHooks({
    vfs,
    resolver,
    typeScript,
    deps: () => deps,
    loadBuiltin: loadBuiltinForLoader,
    required,
    get Module() {
      return nodeModule.Module as unknown as HookedLoadingSeams['Module'];
    },
    execute(filename, load, parent, isMain) {
      if (isMain) pendingMain ??= { id: filename, onMain: mainInstaller ?? publishMainModule };
      const kind = safeEndsWith(filename, '.json') ? 'json' : 'cjs';
      // Beside an ES module: the one `import` made of this file, or `_compile` will.
      const beside =
        registry.get(filename)?.kind === 'esm' ||
        (!hooks.active &&
          filename[0] === '/' &&
          vfs.statSyncOrNull(filename)?.isFile === true &&
          /^(?:esm|typescript)$/.test(resolver.readResolved(filename).kind));
      try {
        return executeCjs(
          { id: filename, kind, source: '', packageRoot: null },
          {
            ...deps,
            registry: beside ? customJsRegistry : registry,
            extensions: Object.assign(Object.create(null), { '.js': load }),
            nodeModulePaths: () => undefined,
          },
          parent,
        );
      } finally {
        if (isMain) pendingMain = undefined;
      }
    },
    mainSource: (file) =>
      mainModule !== undefined && file === mainId && cjsCache()[file] === mainModule
        ? resolver.mainSource?.(file, resolver.readResolved(file).packageRoot)
        : undefined,
    imported: (id) => hasEsmJob(registry, id) || cjsInterop.imported(id),
    sharedWithRequire: (id) =>
      registry.get(id)?.kind !== 'esm' &&
      cjsInterop.current(id) &&
      (cjsCache()[id] !== undefined || !cjsInterop.imported(id)),
    // A loaded ES module needs no text: the file may hold another, or not exist.
    readImported: (id) =>
      hasEsmJob(registry, id)
        ? { id, kind: 'esm', source: '', packageRoot: null }
        : resolveModuleUnhooked(id, id, true),
    loadJson: (resolved) => void deps.loadSyncForImport(resolved),
    staticNames(resolved) {
      try {
        cjsInterop.staticImportNames(resolved);
      } catch {
        // The import that needs the names reports it.
      }
    },
  });
  const nodeModule = createLoaderModule({
    registry,
    // Null prototype: the object every `require.cache` is.
    cache: Object.create(null),
    extensions: Object.create(null),
    detachedRequire: (from) => detachedRequire(from),
    loading: () => hooks.loading,
    deps: () => deps,
    importMain: (file) => {
      const main = esmMainOf(file, resolver);
      if (main === undefined) return false;
      void runEsmMain(loader, () => importMain(() => urlMain(main), publishMainModule));
      return true;
    },
    importCompiledMain: (module, compiled) => {
      if ((module as object) !== markedMain) return false;
      // Node imports the file anew: a CommonJS one is this record, already run.
      const { id } = compiled;
      const read = () => {
        const main = hooks.active
          ? hooks.loading.import(filenameToUrl(id), undefined)
          : importedMain(resolveModuleUnhooked(id, id, true));
        if (main.kind === 'esm') {
          // The ES module takes the name from the CommonJS record, `Module._cache` keeps that one.
          if (registry.get(id)?.kind !== 'esm') registry.invalidate(id);
          cjsInterop.invalidate(id);
        }
        return main;
      };
      void runEsmMain(loader, () => importMain(read, publishMainModule));
      mainModule = undefined;
      publishMainModule(undefined);
      return true;
    },
    readTypeScript: (source, id, format) => compiledTypeScript(source, id, format, typeScript),
    isEsmText: (text, module) => {
      const known = detected?.source === text ? detected.kind : undefined;
      detected = undefined;
      if ((known ?? detectJavaScriptKind(undefined, text, true)) === 'esm') return true;
      // A main broken past its module syntax: `import` refuses its extension before it reads the text.
      if (module !== markedMain || mainId === undefined) return false;
      return !['.js', ''].includes(nodeExtname(mainId)) && isBrokenEsModule(text);
    },
    syncBuiltinESMExports: () => cjsInterop.syncBuiltinExports(),
    registerHooks: (given) => hooks.loading.register(given),
  });
  let mainInstaller: MainClaim['onMain'] | undefined;
  /** A record and the hook for ES module text too, `_compile` imports it. */
  function loadMain(file: string, onMain: MainClaim['onMain']): unknown {
    mainInstaller = onMain;
    try {
      return nodeModule.Module._load(file, null, true);
    } finally {
      mainInstaller = undefined;
    }
  }
  const urlMain = (main: ResolvedModule) =>
    mainByUrl(main, resolver, hooks.active && hooks.loading);
  let pendingResolved: ResolvedModule | undefined;
  const consumePendingResolved = (filename: string): ResolvedModule => {
    if (pendingResolved?.id === filename) {
      const hit = pendingResolved;
      pendingResolved = undefined;
      return hit;
    }
    return resolveModuleUnhooked(filename, filename, false);
  };
  // Only `require` has just read the file: an import can be preloaded, a twin can redirect again.
  const stagePendingResolved = (resolved: ResolvedModule) => {
    if (!resolved.twinCandidate) pendingResolved = resolved;
  };
  // What the default `.js` hook read with the text it compiles: valid for that text only.
  let pendingAnalysis: { readonly source: string; readonly analysis: CjsAnalysis } | undefined;
  const defaultJsExtension: CjsExtensionHook = (module, filename) => {
    if (hooks.active) {
      const { source, format } = hooks.loading.loadSource(module, filename);
      if (format === undefined && isTextFile(filename)) module.exports = source as never;
      else module._compile(source, filename, format);
      return;
    }
    const resolved = consumePendingResolved(filename);
    // An `import` that read the file as CommonJS holds this record (extensionless, `"type": "commonjs"`).
    if (resolved.kind === 'esm' && registry.get(filename) === module && module !== markedMain) {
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
    // Own only: a guest's `Object.prototype.analysis` is no record.
    const analysis = objectHasOwnPrimordial(resolved, 'analysis') ? resolved.analysis : undefined;
    if (analysis !== undefined) pendingAnalysis = { source: resolved.source, analysis };
    module._compile(text, filename, format);
  };
  const defaultJsonExtension: CjsExtensionHook = (module, filename) => {
    const text = hooks.active
      ? hooks.loading.loadSource(module, filename, true).source
      : consumePendingResolved(filename).source;
    module.exports = jsonParsePrimordial(text) as Record<string, unknown>;
  };
  const cjsExtensions = nodeModule.Module._extensions as unknown as CjsExtensions;
  cjsExtensions['.js'] = defaultJsExtension;
  cjsExtensions['.json'] = defaultJsonExtension;
  cjsExtensions['.node'] = (_module, filename) => {
    throw new NotImplementedError(
      'module-loader.native-addon',
      `cannot load native addon ${filename} in the browser runtime`,
    );
  };
  const cwd = opts.cwd ?? STUB_FROM_FILE_DEFAULT;
  const transforms = createEsmTransformCache(opts.esmTransformStore);
  // Node's load cache answers an `import` before the file's format: the ES module a
  // `require(esm)` made, or refused with ERR_REQUIRE_ASYNC_MODULE (Node keeps its job),
  // serves every later import of a file `import` reads otherwise.
  const resolveModuleUnhooked = (
    specifier: string,
    fromFile: string,
    esm: boolean,
  ): ResolvedModule => {
    const found = resolver.resolve(specifier, { fromFile, esm });
    const resolved = esm ? typeScript.read(found, 'import') : found;
    if (!esm || resolved.kind === 'esm' || resolved.kind === 'builtin') return resolved;
    if (hasEsmJob(registry, resolved.id)) return { ...resolved, kind: 'esm' };
    if (!isRefusedRequire(registry, resolved.id)) return resolved;
    // No job left: `require`'s read is the ES module's source.
    const required = resolver.readResolved(resolved.id);
    return required.kind === 'esm' ? required : resolved;
  };
  const resolveModule: typeof deps.resolve = (specifier, fromFile, esm, importer, attributes) =>
    esm && hooks.active
      ? hooks.loading.import(
          specifier,
          importer ? moduleUrl(importer) : filenameToUrl(fromFile),
          attributes,
        )
      : resolveModuleUnhooked(specifier, fromFile, esm);
  const importedCjsDeps = (resolved: ResolvedModule) => {
    if (resolved.hooked === undefined)
      return importedTypeScriptDeps(resolved, deps, requiredMain(pendingMain, resolved.id));
    // Node keeps JSON that is no file out of `require.cache`.
    const beside = resolved.kind === 'json' && resolved.id === resolved.url;
    return {
      ...deps,
      ...(beside && { registry: new ModuleRegistry(), cjsCache: Object.create(null) }),
      extensions: hooks.loading.importedExtensions(resolved),
    };
  };

  /** Node's CommonJS translator: the `Module._load` of the moment loads the file, its answer is not read. */
  const runImported = (resolved: ResolvedModule): unknown => {
    const { id, kind, hooked } = resolved;
    if (kind !== 'cjs' || hooked !== undefined || isTypeScriptFile(id) || !nodeModule.asked())
      return executeCjs(resolved, importedCjsDeps(resolved));
    nodeModule.Module._load(id, undefined, pendingMain?.id === id, undefined);
    return (cjsCache()[id] ?? registry.get(id) ?? { exports: {} }).exports;
  };

  const deps = {
    registry,
    resolver,
    childGlobal,
    get extensions(): CjsExtensions {
      return nodeModule.Module._extensions as unknown as CjsExtensions;
    },
    defaultJsExtension,
    defaultJsonExtension,
    makeRequire,
    get cjsCache() {
      return cjsCache();
    },
    nodeModulePaths: (dir: string): string[] | undefined => nodeModule.Module._nodeModulePaths(dir),
    precomputedCjs(source: string): CjsAnalysis | undefined {
      const pending = pendingAnalysis;
      pendingAnalysis = undefined;
      return pending?.source === source ? pending.analysis : undefined;
    },
    // Node's `new Module`: the current `Module.prototype`, `Object.prototype` when not an object.
    get modulePrototype(): object {
      const proto: unknown = nodeModule.Module.prototype;
      return (typeof proto === 'object' && proto !== null) || typeof proto === 'function'
        ? proto
        : Object.prototype;
    },
    prepareEsmTransform: transforms.prepare,
    staticImportNames: cjsInterop.staticImportNames,
    resolve(
      specifier: string,
      fromFile: string,
      esm: boolean,
      importer?: ResolvedModule,
      attributes?: ImportAttributes,
    ): ResolvedModule {
      return resolveModule(specifier, fromFile, esm, importer, attributes);
    },
    hooks: {
      get active() {
        return hooks.active;
      },
      staticAttributes: importAttributesOf,
      resolveUrl: (specifier: string, importer: ResolvedModule, parent: unknown): string =>
        hooks.loading.resolveImport(
          specifier,
          parent !== undefined && nodeStartupOptions().importMetaResolve
            ? `${parent}`
            : moduleUrl(importer),
        ).url,
    },
    isNodeMain: (id: string): boolean => id === mainEsm,
    claimMain(id: string): MainClaim | undefined {
      const claim = pendingMain;
      if (claim?.id !== id) return undefined;
      pendingMain = undefined;
      // Node Module._load(isMain): process.mainModule, then `id` '.'.
      const onMain = (module: CjsModule): void => {
        mainModule = markedMain = module;
        mainId = id;
        markMain(module, claim);
        claim.onMain(module);
      };
      return { ...claim, onMain };
    },
    loadSync(found: ResolvedModule, parent?: CjsModule): unknown {
      if (found.kind === 'builtin') {
        return loadBuiltinForLoader(found.id);
      }
      const resolved =
        found.kind === 'typescript'
          ? requiredTypeScript(found, typeScript, deps, defaultRequiredEsm.has(found.id))
          : found;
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
      return cjsInterop.loadSyncForImport(resolved, () => runImported(resolved));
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
    // Of an already resolved module (perf #14); ESM jobs deduplicate and handle cycles.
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
      return cjsInterop.importCjs(resolved, () => runImported(resolved));
    },
  };

  function readResolvedById(id: string, esm = false): ResolvedModule {
    if (id.startsWith('node:')) {
      return { id, kind: 'builtin', source: '', packageRoot: null };
    }
    // Re-resolve via the id itself as both specifier and fromFile so the
    // absolute path matches.
    return resolveModuleUnhooked(id, id, esm);
  }

  const asked = createAsked(nodeModule, hooks);
  const resolveSeams: RequireResolveSeams = { resolver, Module: nodeModule.Module, asked, hooks };

  function makeRequire(from: string, parent: CjsModule): CjsRequire {
    // Inline, no wrapper frame: V8 keeps 10, the caller's among them when a required module throws.
    const req = ((specifier: string): unknown => {
      if (typeof specifier !== 'string' || asked(parent, from, specifier))
        return parent.require(specifier);
      const target = resolver.resolvePath(specifier, { fromFile: from, esm: false });
      if (target.kind === 'builtin')
        return cjsCache()[specifier] ? parent.require(specifier) : loadBuiltinForLoader(target.id);
      if (target.canonical && pendingMain?.id !== target.path) {
        const cached = tryLoadCachedCjs(target.path, registry, cjsCache(), parent);
        if (cached !== CJS_CACHE_MISS) return cached;
      }
      return deps.loadSync(resolver.readResolved(target.path), parent);
    }) as CjsRequire;
    req.resolve = createRequireResolve(resolveSeams, from, parent);
    // Node makeRequireFunction: `require.main` is process.mainModule at creation.
    req.main = mainModule;
    req.extensions = deps.extensions;
    req.cache = cjsCache();
    return req;
  }

  const detachedRequire = (from: string) => makeRequire(from, createRequireParent(from, deps));
  if (builtinOverrides === undefined) __setCreateRequireImpl(detachedRequire);

  const loader: ModuleLoader = {
    require(specifier, from = cwd) {
      if (hooks.active || nodeModule.asked()) return detachedRequire(from)(specifier);
      const target = resolver.resolvePath(specifier, { fromFile: from, esm: false });
      if (target.kind === 'builtin') return loadBuiltinForLoader(target.id);
      if (target.canonical && pendingMain?.id !== target.path) {
        const cached = tryLoadCachedCjs(target.path, registry, cjsCache());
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
      if (id === undefined) registry.invalidate();
      else registry.invalidateFile(id);
      customJsRegistry.invalidate(id);
      forgetRefusedRequires(registry, id);
      // Keep derived caches + future import-job lookup coherent with records.
      // Already-returned job promises retain their captured generation.
      if (id === undefined) {
        const cache = cjsCache();
        for (const key of Object.keys(cache)) delete cache[key];
        defaultRequiredEsm.clear();
      } else {
        delete cjsCache()[id];
        defaultRequiredEsm.delete(id);
      }
      transforms.forget(id);
      typeScript.forget(id);
      cjsInterop.invalidate(id);
      hooks.invalidate(id);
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

  // ADR-0594: an ES module entry still evaluating when the loop drained ends with Node's warnings and 13.
  const trackEsmEntry = (resolved: ResolvedModule) =>
    trackEntryEvaluation(() => {
      const record = registry.get(moduleKey(resolved));
      const job = record === undefined ? undefined : currentJob(record, deps);
      return job === undefined ? '' : unsettledTopLevelAwaitWarnings(job, deps);
    });
  function importMain(
    resolve: () => ResolvedModule,
    onMain: (module: CjsModule) => void,
    onEsm?: () => void,
    onThrow?: MainClaim['onThrow'],
  ): Promise<NamespaceBox> {
    importStarted();
    try {
      const found = resolve();
      // Told before the text is stripped or refused, as Node asks its name first.
      const named = isEsmMain(found);
      if (named) onEsm?.();
      const resolved = readMain(found, typeScript);
      // Claimed synchronously by the CJS execution; an ES module entry never is.
      pendingMain = { id: resolved.id, onMain, imported: importsEveryMain(), onThrow };
      if (resolved.kind === 'esm') mainEsm = moduleKey(resolved);
      if (!named && (resolved.kind === 'esm' || resolved.kind === 'unknown')) onEsm?.();
      const loaded = deps.loadAsyncResolved(resolved);
      pendingMain = undefined;
      if (resolved.kind === 'esm') {
        const settled = trackEsmEntry(resolved);
        // As Node's `import()`: its `then` export runs once, nothing waits on it (`namespace-box.ts`).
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
  nodeMainImports.set(loader, (specifier, from, onMain, onEsm, onThrow) => {
    const at = { fromFile: from, esm: true, main: true };
    // A CommonJS main runs in it, an ES module in a promise job behind it and the preloads' ticks.
    const turn = openTurn();
    let returned = false;
    try {
      let loaded: Promise<NamespaceBox>;
      if (nodeModule.runMain() !== undefined) {
        nodeModule.Module.runMain(specifier);
        loaded = Promise.resolve(boxNamespace({}));
      } else if (!importsEveryMain() && nodeModule.asked() && !esmMainOf(specifier, resolver)) {
        loaded = Promise.resolve(boxNamespace({ default: loadMain(specifier, onMain) }));
      } else {
        const main = importsEveryMain() ? mainAt(specifier) : resolver.resolve(specifier, at);
        if (isEsmMain(main)) loaded = importMain(() => urlMain(main), onMain, onEsm);
        else if (hooks.active || isLoaded(main.id) || hasGuestHook(main.id, deps))
          loaded = Promise.resolve(boxNamespace({ default: loadMain(main.id, onMain) }));
        else loaded = importMain(() => main, onMain, onEsm, onThrow);
      }
      returned = true;
      return loaded;
    } finally {
      closeTurn(turn, returned);
    }
  });

  return {
    loader,
    runNodeEvalScript(source, name = '[eval]', imports = false) {
      const filename = joinPath(cwd, name);
      const record = createModuleRecord(name, 'cjs');
      const moduleObject = initialiseDetachedCjsRecord(record, deps, filename);
      const require = makeRequire(filename, moduleObject);
      installNodeEvalCjsBindings(moduleObject, require, name);
      let rewritten: ReturnType<typeof rewriteCjsSource> = { source, shifts: [] };
      try {
        rewritten = imports
          ? rewriteCjsSource(source, filename, NODE_EVAL_IMPORT)
          : rewriteScript(source);
      } catch (error) {
        // No script: V8 words it.
        if (!(error instanceof ModuleLoadError)) throw error;
      }
      if (rewritten.source.includes(NODE_EVAL_IMPORT))
        objectDefinePropertyPrimordial(globalThis, NODE_EVAL_IMPORT, {
          value: createDynamicImport(filename, deps),
          configurable: true,
        });
      const url = nameEvalScript(name, source, rewritten.shifts);
      const turn = openTurn();
      let returned = false;
      try {
        const result = callNoting(
          indirectEvalPrimordial,
          globalThis,
          `${rewritten.source}\n//# sourceURL=${url}`,
        );
        returned = true;
        return result;
      } finally {
        closeTurn(turn, returned);
      }
    },
    importNodeEvalModule(source) {
      importStarted();
      const cwd = getProcessCwd();
      // Not the process's main: `import.meta.main` is false, as Node's.
      const resolved: ResolvedModule = {
        id: joinPath(cwd, '[eval1]'),
        // Node resolves the name against the directory's URL: its brackets stay.
        url: `${fileURLFromResolvedPath(joinPath(cwd, '-')).href.slice(0, -1)}[eval1]`,
        kind: 'esm',
        source: source.replace(/^#!.*/, ''),
        packageRoot: null,
      };
      // As a file's: the preloads' ticks are ahead of the module.
      const loaded = runTurn(() => deps.loadAsyncResolved(resolved));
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
  readonly precomputedAnalysis?: ModuleAnalysisLookup;
}): NodeEvalScriptRunner {
  const core = createModuleLoaderCore(opts.vfs, {
    cwd: opts.cwd,
    ...(opts.twinSubstitution === undefined ? {} : { twinSubstitution: opts.twinSubstitution }),
    ...(opts.precomputedAnalysis === undefined
      ? {}
      : { precomputedAnalysis: opts.precomputedAnalysis }),
  });
  return {
    registry: core.loader.registry,
    loader: core.loader,
    run: (source) => core.runNodeEvalScript(source, opts.name, opts.imports),
    importModule: (source) => core.importNodeEvalModule(source),
  };
}
