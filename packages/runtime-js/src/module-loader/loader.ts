import { createHttpBuiltins } from '@riftydev/io';
import { closeTurn, openTurn, runTurn } from '@riftydev/io/internal';
import type { FsSync } from '@riftydev/vfs';
import { joinPath, linkView } from '@riftydev/vfs/internal';
import { trackEntryEvaluation } from '../builtins/entry-unsettled-await.ts';
import { __setCreateRequireImpl } from '../builtins/module.ts';
import { nodeMainImports, publishMainModule, runEsmMain } from '../builtins/node-entry-main.ts';
import { nameEvalScript } from '../internal/error-stack-hook.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { loaderEnvironment } from '../internal/loader-environment.ts';
import { addonRefusal } from '../internal/native-addon.ts';
import { NODE_EVAL_IMPORT } from '../internal/node-process-globals.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { importSettled, importStarted } from '../internal/pending-imports.ts';
import { type BuiltinOverrides, setSameRealmLoader } from '../internal/same-realm-loader.ts';
import { callNoting } from '../internal/throw-place.ts';
import { publishRuntimeGlobal } from '../internal/worker-globals.ts';
import { takeBuiltinNames } from './builtin-names.ts';
import { CJS_CACHE_MISS, tryLoadCachedCjs, visibleModule } from './cjs-cache.ts';
import { createCjsInteropAuthority } from './cjs-interop-authority.ts';
import type { CjsAnalysis } from './cjs-source-rewrite.ts';
import {
  type CjsExtensionHook,
  type CjsExtensions,
  type CjsLoaderDeps,
  type CjsRequire,
  createRequireParent,
  executeCjs,
  hasGuestHook,
  initialiseDetachedCjsRecord,
  registeredExtension,
  rewriteCjsSource,
} from './cjs.ts';
import { createDynamicImport } from './dynamic-import.ts';
import { ModuleLoadError } from './errors.ts';
import { currentJob, hasEsmJob, requireCycleError } from './esm-job-state.ts';
import { executeEsm, forgetRefusedRequires, refusedRequire } from './esm-job.ts';
import { createEsmTransformCache } from './esm-transform-cache.ts';
import { unsettledTopLevelAwaitWarnings } from './esm-unsettled-report.ts';
import { createLoaderHooks } from './hooked-loading-file.ts';
import type { HookedLoadingSeams } from './hooked-loading.ts';
import { importAttributesOf } from './import-attributes.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { parseJsonModule } from './json-module.ts';
import { loadBuiltinOrThrow } from './load-builtin.ts';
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
  readsAsEsm,
  requiredMain,
  runnerStarts,
  startedByRunner,
  tellTestProgram,
  tellingThrow,
} from './main-routing.ts';
import { createLoaderModule } from './module-binding.ts';
import { filenameToUrl, moduleUrl } from './module-url.ts';
import { type NamespaceBox, boxNamespace } from './namespace-box.ts';
import { installNodeEvalCjsBindings } from './node-eval-cjs-bindings.ts';
import { type NodeEvalName, projectNodeEvalError } from './node-eval-error.ts';
import { nodeEvalModule } from './node-eval-module.ts';
import { type CjsModule, ModuleRegistry, createModuleRecord } from './registry.ts';
import { type RequireResolveSeams, createAsked, createRequireResolve } from './require-resolve.ts';
import {
  type ModuleAnalysisLookup,
  formatOf,
  hasUnmappedExtension,
  isJsonOfUrl,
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
import { moduleReports } from './watch-reports.ts';

export type { ModuleLoader, ModuleLoaderOptions, NodeEvalScriptRunner } from './loader-types.ts';
export type { PathAliases } from './resolver.ts';

const STUB_FROM_FILE_DEFAULT = '/__entry__';
// biome-ignore lint/security/noGlobalEval: exact unwrapped Node CLI eval seam.
const indirectEvalPrimordial = globalThis.eval;
const objectDefinePropertyPrimordial = Object.defineProperty;
const objectHasOwnPrimordial = Object.hasOwn;

export { projectNodeEvalError };

setSameRealmLoader(
  (store, cwd, overrides, childGlobal) =>
    createModuleLoaderCore(store, { cwd }, overrides, childGlobal).loader,
);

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
  // The CommonJS record a replaced `.js` handler makes of a file that has an ES module job already:
  // apart, so that job's record does not bypass the handler.
  // Also `require`'s CommonJS instance of a file `import` reads as ESM (`besideImport`).
  const customJsRegistry = new ModuleRegistry();
  let childProcessBuiltin: Record<string, unknown> | undefined;
  const resolver = createResolver(vfs, opts, () => Object.keys(deps.extensions));
  const { stats } = resolver;
  const http = createHttpBuiltins?.(loaderEnvironment());
  const builtinForLoader = (id: string): Record<string, unknown> => {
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
  const loadBuiltinForLoader = (id: string) => takeBuiltinNames(builtinForLoader(id));
  const cjsInterop = createCjsInteropAuthority({
    registry,
    // Node's one `Module._cache`: a hook's CommonJS module is what `import` gets too.
    cjsRecord: (id) => {
      const custom = customJsRegistry.get(id);
      return custom && visibleModule(cjsCache(), id) === custom
        ? custom
        : (registry.get(id) ?? custom);
    },
    get cache() {
      return cjsCache();
    },
    resolver,
    loadBuiltin: loadBuiltinForLoader,
    runsAsJs: (path) => registeredExtension(path, deps) === '.js',
    reexport: (specifier, from) =>
      from.hooked !== undefined || nodeModule.asked()
        ? hooks.loading.reexport(specifier, from)
        : undefined,
  });
  // Node's `.js` handler also takes a file of an unmapped extension (ESM by syntax detection).
  const viaJsHook = (id: string): boolean =>
    safeEndsWith(id, '.js') || isTypeScriptFile(id) || hasUnmappedExtension(id);
  const typeScript = new TypeScriptSources();
  const isLoaded = (id: string) => id in cjsCache() || hasEsmJob(registry, id);
  let detected: ResolvedModule | undefined;
  const hooks = createLoaderHooks({
    vfs,
    resolver,
    typeScript,
    deps: () => deps,
    loadBuiltin: loadBuiltinForLoader,
    ownBuiltin: builtinForLoader,
    required: (filename, parent) => tryLoadCachedCjs(filename, registry, cjsCache(), parent),
    get Module() {
      return nodeModule.Module as unknown as HookedLoadingSeams['Module'];
    },
    execute(filename, load, parent, isMain) {
      if (isMain) pendingMain ??= { onMain: publishMainModule, ...mainInstaller, id: filename };
      const kind = safeEndsWith(filename, '.json') ? 'json' : 'cjs';
      const held = registry.get(filename);
      try {
        // Beside an ES module, made by `import` or by `_compile` to come, and what an `import` holds.
        const esm = held?.kind === 'esm' || (!hooks.active && readsAsEsm(filename, vfs, resolver));
        return executeCjs(
          { id: filename, kind, source: '', packageRoot: null, hooked: false },
          {
            ...deps,
            registry: esm || held?.cjsNamespace ? customJsRegistry : registry,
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
    readImported(place) {
      const earlier = imported(place);
      // A loaded ES module needs no text: the file may hold another, or not exist.
      if (earlier === undefined || earlier.kind === 'esm') return earlier;
      const { id, suffix, url } = place;
      const read = resolver.resolve(id, { fromFile: id, esm: true });
      return { ...(imported({ ...read, suffix }) as ResolvedModule), url };
    },
    loadJson: (resolved) => void deps.loadSyncForImport(resolved),
    staticNames: (resolved) => void cjsInterop.staticImportNames(resolved),
    requested: (directory, request) => reports?.requested(directory, request),
  });
  const nodeModule = createLoaderModule({
    globalPaths: resolver.globalPaths,
    registry,
    stats,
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
  let mainInstaller: Pick<MainClaim, 'onMain' | 'onThrow'> | undefined;
  /** A record and the hook for ES module text too, `_compile` imports it. */
  function loadMain(file: string, installer: NonNullable<typeof mainInstaller>): NamespaceBox {
    mainInstaller = installer;
    try {
      return boxNamespace({ default: nodeModule.Module._load(file, null, true, undefined) });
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
    if (resolved.refused) throw resolved.refused;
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
    module.exports = parseJsonModule(text, filename) as Record<string, unknown>;
  };
  const cjsExtensions = nodeModule.Module._extensions as unknown as CjsExtensions;
  cjsExtensions['.js'] = defaultJsExtension;
  cjsExtensions['.json'] = defaultJsonExtension;
  cjsExtensions['.node'] = (_module, filename) => {
    throw addonRefusal(filename, vfs.readFileBytesSync(filename));
  };
  const cwd = opts.cwd ?? STUB_FROM_FILE_DEFAULT;
  const transforms = createEsmTransformCache(opts.esmTransformStore);
  /** What a URL has loaded is its module, whatever its file holds since. */
  const imported = (found: ResolvedModule): ResolvedModule | undefined => {
    const key = moduleKey(found);
    if (hasEsmJob(registry, key)) return { ...found, typescript: false, kind: 'esm' };
    // Node keeps the job of a `require(esm)` refused with ERR_REQUIRE_ASYNC_MODULE.
    const refused = refusedRequire(registry, key);
    if (refused || !cjsInterop.imported(key)) return refused;
    const isCode = found.kind === 'esm' || found.kind === 'typescript';
    return { ...found, typescript: false, kind: isCode ? 'cjs' : found.kind };
  };
  const resolveModuleUnhooked = (
    specifier: string,
    fromFile: string,
    esm: boolean,
  ): ResolvedModule => {
    const found = resolver.resolve(specifier, { fromFile, esm });
    if (!esm || found.kind === 'builtin') return found;
    return imported(found) ?? typeScript.read(found, 'import');
  };
  const resolveModule: CjsLoaderDeps['resolve'] = (specifier, from, esm, importer, attributes) => {
    const url = () => (importer ? moduleUrl(importer) : filenameToUrl(from));
    const found =
      esm && hooks.active
        ? hooks.loading.import(specifier, url(), attributes)
        : resolveModuleUnhooked(specifier, from, esm);
    // Node takes a builtin's names as the graph loads: one that then fails to has settled them.
    if (esm && found.kind === 'builtin') loadBuiltinForLoader(found.id);
    return found;
  };
  const importedCjsDeps = (resolved: ResolvedModule) => {
    // The ES module another URL made of the file keeps its record.
    const target = hasEsmJob(registry, resolved.id) ? customJsRegistry : registry;
    const own = { ...deps, registry: target };
    if (resolved.hooked === undefined)
      return importedTypeScriptDeps(resolved, own, requiredMain(pendingMain, resolved.id));
    // Node keeps JSON that is no file out of `require.cache`.
    const beside = resolved.kind === 'json' && resolved.id === resolved.url;
    return {
      ...own,
      ...(beside && { registry: new ModuleRegistry(), cjsCache: Object.create(null) }),
      extensions: hooks.loading.importedExtensions(resolved),
    };
  };

  /** Node's CommonJS translator: the `Module._load` of the moment loads a file not loaded yet, its answer is not read. */
  const importedRun = (resolved: ResolvedModule) => (): unknown => {
    const { id, kind, hooked } = resolved;
    if (isJsonOfUrl(resolved)) return parseJsonModule(resolved.source, id);
    const own = kind !== 'cjs' || hooked || isTypeScriptFile(id);
    if (own || !nodeModule.asked() || cjsCache()[id]?.loaded)
      return executeCjs(resolved, importedCjsDeps(resolved));
    const options = hooks.active ? hooks.loading.importedOptions(resolved) : undefined;
    nodeModule.Module._load(id, undefined, pendingMain?.id === id, options);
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
    published: cjsInterop.published,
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
    resolve: resolveModule,
    hooks: {
      get inOrder() {
        return hooks.active || reports !== undefined;
      },
      get active() {
        return hooks.active;
      },
      staticAttributes: importAttributesOf,
      resolveUrl: (specifier: string, importer: ResolvedModule, parent: unknown): string =>
        hooks.loading.metaResolve(
          specifier,
          parent !== undefined && nodeStartupOptions().importMetaResolve
            ? `${parent}`
            : moduleUrl(importer),
        ),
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
        found.kind === 'typescript' ? requiredTypeScript(found, typeScript, deps) : found;
      // As in Node an ES module goes through `require.extensions` too and has its `require.cache`
      // entry; only the default `.js` hook imports it.
      if (resolved.kind === 'esm') {
        return executeCjs(
          { ...resolved, kind: 'cjs' },
          { ...deps, registry: customJsRegistry },
          parent,
          () => stagePendingResolved(found),
        );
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
      return cjsInterop.loadSyncForImport(resolved, importedRun(resolved));
    },
    primeSyncImport(resolved: ResolvedModule): Record<string, unknown> {
      return cjsInterop.primeSyncImport(resolved);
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
      return cjsInterop.importCjs(resolved, importedRun(resolved));
    },
  };

  const reports = moduleReports(
    { deps, resolver, extensions: () => Object.keys(deps.extensions) },
    vfs,
    loadBuiltinForLoader,
  );
  const asked = createAsked(nodeModule, hooks);
  const resolveSeams: RequireResolveSeams = { resolver, Module: nodeModule.Module, asked, hooks };

  function makeRequire(from: string, parent: CjsModule): CjsRequire {
    // Inline, no wrapper frame: V8 keeps 10, the caller's among them when a required module throws.
    const req = ((specifier: string): unknown => {
      if (typeof specifier !== 'string' || specifier === '' || asked(parent, from, specifier))
        return parent.require(specifier);
      let loads = false;
      stats.depth++;
      try {
        reports?.requested(parent.path, specifier);
        const target = resolver.resolvePath(specifier, {
          fromFile: from,
          esm: false,
          byModule: true,
          requiredBy: parent,
        });
        if (target.kind === 'builtin')
          return cjsCache()[specifier]
            ? parent.require(specifier)
            : loadBuiltinForLoader(target.id);
        if (target.canonical && pendingMain?.id !== target.path) {
          const cached = tryLoadCachedCjs(target.path, registry, cjsCache(), parent);
          if (cached !== CJS_CACHE_MISS) return cached;
        }
        const file = hooks.read(parent, specifier, target.path);
        loads = true;
        const exports = deps.loadSync(file, parent);
        loads = false;
        return exports;
      } finally {
        stats.depth--;
        // No `catch`: where it was thrown would be here.
        if (loads) hooks.forget(parent, specifier);
      }
    }) as CjsRequire;
    req.resolve = createRequireResolve(resolveSeams, from, parent);
    // Node makeRequireFunction: `require.main` is process.mainModule at creation.
    req.main = mainModule;
    req.extensions = deps.extensions;
    req.cache = cjsCache();
    return req;
  }

  const detachedRequire = (from: string) => makeRequire(from, createRequireParent(from, deps));
  if (builtinOverrides === undefined) {
    __setCreateRequireImpl(detachedRequire);
    publishRuntimeGlobal('builtin', builtinForLoader);
    publishRuntimeGlobal('importFrom', (file) => createDynamicImport(file, deps));
  }

  const loader: ModuleLoader = {
    require(specifier, from = cwd) {
      if (hooks.active || nodeModule.asked()) {
        const inside = vfs.statSyncOrNull(from)?.isDirectory;
        return detachedRequire(inside ? joinPath(from, '[module]') : from)(specifier);
      }
      stats.depth++;
      try {
        reports?.requested(from, specifier);
        const target = resolver.resolvePath(specifier, { fromFile: from, esm: false });
        if (target.kind === 'builtin') return loadBuiltinForLoader(target.id);
        if (target.canonical && pendingMain?.id !== target.path) {
          const cached = tryLoadCachedCjs(target.path, registry, cjsCache());
          if (cached !== CJS_CACHE_MISS) return cached;
        }
        return deps.loadSync(resolver.readResolved(target.path));
      } finally {
        stats.depth--;
      }
    },
    async import(specifier, from = cwd) {
      importStarted();
      try {
        const resolved = deps.resolve(specifier, from, true);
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
      } else {
        delete cjsCache()[id];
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
      return unsettledTopLevelAwaitWarnings(record && currentJob(record, deps), deps);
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
      reports?.main(found, named);
      const resolved = readMain(found, typeScript);
      // Claimed synchronously by the CJS execution; an ES module entry never is.
      const imported = importsEveryMain();
      const forRunner = runnerStarts();
      pendingMain = { id: resolved.id, onMain, imported, onThrow: imported ? undefined : onThrow };
      if (resolved.kind === 'esm') mainEsm = moduleKey(resolved);
      if (!named && resolved.kind === 'esm') reports?.mainImported(resolved);
      if (!named && (resolved.kind === 'esm' || resolved.kind === 'unknown')) onEsm?.();
      // `Module._load` runs it: no names are read ahead, so what it requires has it as its parent.
      const required = resolved.kind === 'cjs' && requiredMain(pendingMain, resolved.id);
      // Its throw rejects: `onThrow` has told it, and the turn's ticks run before its promise jobs.
      const loaded = required
        ? new Promise<NamespaceBox>((done) =>
            done(boxNamespace({ default: importedRun(resolved)() })),
          )
        : deps.loadAsyncResolved(resolved);
      const run = imported && cjsCache()[resolved.id]; // Not claimed yet: by a preload.
      if (run) deps.claimMain?.(resolved.id)?.onMain(run);
      pendingMain = undefined;
      if (resolved.kind === 'esm' && !forRunner) {
        const settled = trackEsmEntry(resolved);
        // As Node's `import()`: its `then` export runs once, nothing waits on it (`namespace-box.ts`).
        void loaded.then((box) => {
          settled();
          return box.namespace;
        }, settled);
      }
      if (onThrow && (imported || resolved.kind === 'esm')) tellTestProgram(loaded, onThrow);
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
    const byRequire = (file: string) =>
      tellingThrow((told) => loadMain(file, { onMain, onThrow: told }), onThrow);
    try {
      let loaded: Promise<NamespaceBox>;
      if (!startedByRunner() && nodeModule.runMain(specifier))
        loaded = Promise.resolve(boxNamespace({}));
      else if (!importsEveryMain() && nodeModule.asked() && !esmMainOf(specifier, resolver)) {
        loaded = byRequire(specifier);
      } else {
        const main = importsEveryMain() ? mainAt(specifier) : resolver.resolve(specifier, at);
        if (isEsmMain(main)) loaded = importMain(() => urlMain(main), onMain, onEsm, onThrow);
        else if (hooks.active || isLoaded(main.id) || hasGuestHook(main.id, deps))
          loaded = byRequire(main.id);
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
      const resolved = nodeEvalModule(source);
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
