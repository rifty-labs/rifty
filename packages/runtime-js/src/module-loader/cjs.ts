import { basename, dirname, joinPath } from '@riftydev/vfs/internal';
import type { Program } from 'acorn';
import { keepModuleText } from '../internal/error-stack-hook.ts';
import { HostFunction } from '../internal/host-function.ts';
import { importSettled, importStarted } from '../internal/pending-imports.ts';
import { callNoting, rethrow } from '../internal/throw-place.ts';
import { keepSourceMap } from '../source-maps/index.ts';
import {
  asyncToken,
  collectAsyncContextWraps,
  installMark,
  parseNotingAsync,
} from './async-context-rewrite.ts';
import { CJS_CACHE_MISS, attachCjsChild, cachedExports } from './cjs-cache.ts';
import { compileCjsFactory } from './cjs-factory.ts';
import { type CjsAnalysis, analyzedCjsSource, cjsHelperNames } from './cjs-source-rewrite.ts';
import { ModuleLoadError } from './errors.ts';
import { type EsmEdit, applyEdits } from './esm-edits.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';
import { routeConstructor } from './function-import-routing.ts';
import { dynamicImportAttributes } from './import-attributes.ts';
import type { MainClaim } from './main-routing.ts';
import type { ImportAttributes } from './module-hooks.ts';
import { guestFunction } from './realm-function.ts';
import {
  type CjsModule,
  type ModuleRecord,
  type ModuleRegistry,
  createModuleRecord,
} from './registry.ts';
import type { RequireResolve } from './require-resolve.ts';
import type { ResolvedModule } from './resolver.ts';
import type { Resolver } from './resolver.ts';
import { rewriteScript } from './script-rewrite.ts';

const objectHasOwn = Object.hasOwn;
const ownDescriptor = Object.getOwnPropertyDescriptor;
const getPrototypeOf = Object.getPrototypeOf;
const setPrototypeOf = Object.setPrototypeOf;
const arrayIndexOfPrimordial = Array.prototype.indexOf;
const arraySplicePrimordial = Array.prototype.splice;
const jsonStringifyPrimordial = JSON.stringify;
const objectDefinePropertyPrimordial = Object.defineProperty;
const reflectApplyPrimordial = Reflect.apply;
const stringIndexOfPrimordial = String.prototype.indexOf;
const stringLastIndexOfPrimordial = String.prototype.lastIndexOf;
const stringSlicePrimordial = String.prototype.slice;
const TypeErrorConstructor = TypeError;

function stringIndexOf(value: string, search: string, fromIndex: number): number {
  return reflectApplyPrimordial(stringIndexOfPrimordial, value, [search, fromIndex]) as number;
}

function stringLastIndexOf(value: string, search: string): number {
  return reflectApplyPrimordial(stringLastIndexOfPrimordial, value, [search]) as number;
}

function stringSlice(value: string, start: number): string {
  return reflectApplyPrimordial(stringSlicePrimordial, value, [start]) as string;
}

export interface CjsLoaderDeps {
  readonly childGlobal?: object | undefined;
  readonly registry: ModuleRegistry;
  readonly resolver: Resolver;
  /** Loader-owned mutable table shared by local require and createRequire. */
  readonly extensions: CjsExtensions;
  /** Loader-owned `.js` identity; replacements own unregistered suffixes. */
  readonly defaultJsExtension: CjsExtensionHook;
  /** Loader-owned `.json` identity; only untouched default hooks reuse the just-read source. */
  readonly defaultJsonExtension?: CjsExtensionHook;
  /** Create a require bound to `fromFile`, including the shared extensions table. */
  makeRequire(fromFile: string, parent?: CjsModule): CjsRequire;
  /**
   * Load any module synchronously by resolved id. ESM may return a namespace,
   * a synthetic default facade, or the exact `"module.exports"` binding.
   */
  loadSync(resolved: ResolvedModule, parent?: CjsModule): unknown;
  loadAsync(id: string): Promise<import('./namespace-box.ts').NamespaceBox>;
  loadAsyncResolved(resolved: ResolvedModule): Promise<import('./namespace-box.ts').NamespaceBox>;
  resolve(
    specifier: string,
    fromFile: string,
    esm: boolean,
    importer?: ResolvedModule,
    attributes?: ImportAttributes,
  ): ResolvedModule;
  /** Node's `Module._cache`: the one `require.cache` object, keyed by filename. */
  readonly cjsCache: Record<string, CjsModule>;
  /** The entry `id` runs as Node's main module: returns its installer once. */
  claimMain?(id: string): MainClaim | undefined;
  /** This generation's `Module.prototype`: CJS records inherit it (`builtins/module.ts`). */
  readonly modulePrototype: object;
  /** The analysis computed ahead for exactly `source`, taken once (`ResolvedModule.analysis`). */
  precomputedCjs?(source: string): CjsAnalysis | undefined;
}

export type CjsExtensionHook = (this: CjsExtensions, module: CjsModule, filename: string) => void;
export type CjsExtensions = Record<string, CjsExtensionHook>;

export type CjsRequire = ((specifier: string) => unknown) & {
  resolve: RequireResolve;
  cache: Record<string, CjsModule>;
  extensions: CjsExtensions;
  main: CjsModule | undefined;
};

function snippetForSource(source: string, stack: string): string {
  const m = /<anonymous>:(\d+):(\d+)/.exec(stack);
  if (!m) return '';
  const srcLine = Number(m[1]) - 2;
  const lines = source.split('\n');
  if (srcLine < 1 || srcLine > lines.length) return '';
  const start = Math.max(0, srcLine - 3);
  const end = Math.min(lines.length, srcLine + 2);
  const numbered = lines
    .slice(start, end)
    .map((l, i) => {
      const n = start + i + 1;
      const marker = n === srcLine ? '>> ' : '   ';
      return `${marker}${String(n).padStart(5, ' ')} | ${l.length > 200 ? `${l.slice(0, 200)}…` : l}`;
    })
    .join('\n');
  return `\nNear line ${srcLine}:\n${numbered}`;
}

// `eval`: its literal text may spell `import` with an escape.
const routingToken = /\b(?:Function|import|eval)\b/;

/** A script (`node -e` text): its `Function` is the realm's, a syntax error without `import()` V8's to report. */
export function rewriteCjsSource(
  source: string,
  id: string,
  dynamicImport: string,
): { source: string; shifts: readonly number[] } {
  if (!routingToken.test(source)) return rewriteScript(source);
  const edits = cjsEdits(source, id, dynamicImport);
  if (edits.length === 0) return { source, shifts: [] };
  const { body, columnShifts } = applyEdits(source, [edits]);
  installMark(source, edits);
  return { source: body, shifts: columnShifts };
}

/** The context wraps, then the routing edits. */
function cjsEdits(
  source: string,
  id: string,
  dynamicImport: string,
  functionConstructor?: string,
): readonly EsmEdit[] {
  const suspends = asyncToken.test(source);
  if (!suspends && !routingToken.test(source)) return [];
  let program: Program;
  let suspending: readonly object[];
  try {
    ({ program, suspending } = parseNotingAsync(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: functionConstructor !== undefined,
      allowReturnOutsideFunction: true,
      allowHashBang: true,
      locations: false,
    }));
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      id,
      `Failed to parse CJS source for ${id}: ${msg}`,
      id,
    );
  }
  const routing = collectRoutingEdits(program, {
    dynamicImport,
    functionConstructor,
    evalIn: source,
    sloppy: true,
  });
  return suspends ? [...collectAsyncContextWraps(suspending, source).wraps, ...routing] : routing;
}

/** What {@link compileCjsSource} compiles of `sourceText`: its helper names and their edits. */
export function analyzeCjsSource(sourceText: string, filename: string): CjsAnalysis {
  const helpers = cjsHelperNames(sourceText);
  const edits = cjsEdits(sourceText, filename, ...helpers);
  // Own `edits`, `undefined` too: a guest's `Object.prototype` lends none.
  return { helpers, edits: edits.length === 0 ? undefined : edits };
}

/** `import()` of the CommonJS code in `filename`. */
export function createDynamicImport(filename: string, deps: CjsLoaderDeps) {
  // ADR-0594: pending until it settles (it holds the loop only where rifty keeps main's outcome).
  return async (specifier: unknown, options?: unknown): Promise<Record<string, unknown>> => {
    importStarted();
    try {
      const name = toDynamicImportSpecifier(specifier);
      const dep = deps.resolve(name, filename, true, undefined, dynamicImportAttributes(options));
      const box = dep.hooked === undefined ? deps.loadAsync(dep.id) : deps.loadAsyncResolved(dep);
      return (await box).namespace;
    } finally {
      importSettled();
    }
  };
}

// Node `Module.prototype._compile`: (exports, require, module, __filename, __dirname).
type CjsFactory = (
  exports: Record<string, unknown>,
  require: CjsRequire,
  module: CjsModule,
  __filename: string,
  __dirname: string,
) => unknown;

/** What `callNoting` calls to run the module: `_compile` does itself, for as few frames as Node's. */
export function compiledCjs(
  moduleObject: CjsModule,
  sourceText: string,
  filename: string,
  deps: CjsLoaderDeps,
): [CjsFactory, self: unknown, ...Parameters<CjsFactory>] {
  const require = deps.makeRequire(filename, moduleObject);
  const dynamicImport = createDynamicImport(filename, deps);

  // A record (ADR-0572 Corrections 2026-12-21) also stands for the factory's body check.
  const known = deps.precomputedCjs?.(sourceText);
  const analysis = known ?? analyzeCjsSource(sourceText, filename);
  const { helpers } = analysis;
  const { source, shifts } = analyzedCjsSource(sourceText, analysis);
  installMark(sourceText, analysis.edits);
  let fn: CjsFactory;
  try {
    fn = compileCjsFactory(
      helpers,
      source,
      filename,
      deps.childGlobal,
      shifts,
      known !== undefined,
    )(
      dynamicImport,
      routeConstructor(HostFunction, 'function', dynamicImport, filename, guestFunction),
    ) as CjsFactory;
  } catch (error) {
    // `new Function` SyntaxError has no file context — surface a directed
    // error naming the module (mirrors the ESM path in esm.ts).
    const message = (error as Error).message ?? String(error);
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      filename,
      `Failed to compile CJS module ${filename}: ${message}${snippetForSource(sourceText, (error as Error).stack ?? '')}`,
      filename,
    );
  }

  keepSourceMap(filename, sourceText, moduleObject);
  keepModuleText(filename, sourceText);
  const { exports } = moduleObject;
  return [fn, exports, exports, require, moduleObject, filename, dirname(filename)];
}

export const compileCjsSource = (...source: Parameters<typeof compiledCjs>): unknown =>
  callNoting(...compiledCjs(...source));

// Node `Module._nodeModulePaths`: no `node_modules/node_modules` entry.
function moduleLookupPaths(filename: string): string[] {
  const paths: string[] = [];
  let current = dirname(filename);
  for (;;) {
    if (basename(current) !== 'node_modules') paths.push(joinPath(current, 'node_modules'));
    if (current === '/') return paths;
    current = dirname(current);
  }
}

function initialiseCjsRecord(
  record: ModuleRecord,
  deps: CjsLoaderDeps,
  parent: CjsModule | null | undefined,
  identity: {
    readonly filename: string;
    readonly path: string;
  } = {
    filename: record.id,
    path: dirname(record.id),
  },
): CjsModule {
  record.filename = identity.filename;
  record.path = identity.path;
  record.paths = moduleLookupPaths(identity.filename);
  // Node reaches `module.parent` through a deprecated accessor on
  // `Module.prototype`, so it is readable (nodemon walks it) but never an own
  // enumerable key.
  objectDefinePropertyPrimordial(record, 'parent', {
    value: parent,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  record.children = [];
  record.loaded = false;
  record.exports = {};
  setPrototypeOf(record, deps.modulePrototype);
  return record as CjsModule;
}

/** Node `createRequire(filename)`: a detached `new Module(filename)` its require hangs from. */
export function createRequireParent(filename: string, deps: CjsLoaderDeps): CjsModule {
  return initialiseCjsRecord(createModuleRecord(filename, 'cjs'), deps, undefined);
}

/** Initialise Node's synthetic eval module without inserting it into `require.cache`. */
export function initialiseDetachedCjsRecord(
  record: ModuleRecord,
  deps: CjsLoaderDeps,
  filename: string,
): CjsModule {
  return initialiseCjsRecord(record, deps, undefined, { filename, path: '.' });
}

function detachFailedCjsChild(parent: CjsModule | null | undefined, child: CjsModule): void {
  const siblings: unknown = parent?.children;
  if (!Array.isArray(siblings)) return;
  const index = reflectApplyPrimordial(arrayIndexOfPrimordial, siblings, [child]) as number;
  if (index !== -1) reflectApplyPrimordial(arraySplicePrimordial, siblings, [index, 1]);
}

function hasExtensionAccessor(extensions: CjsExtensions, key: string): boolean {
  const entry = ownDescriptor(extensions, key);
  return entry !== undefined && !objectHasOwn(entry, 'value');
}

/** The longest `.` suffix of a file's name, or of a suffix: no leading dot counts. */
function nextSuffix(path: string): string | undefined {
  const name = stringSlice(path, stringLastIndexOf(path, '/') + 1);
  const index = stringIndexOf(name, '.', 1);
  return index === -1 ? undefined : stringSlice(name, index);
}

function selectCjsExtension(filename: string, deps: CjsLoaderDeps) {
  // Even a getter returning the default may rewrite the file before dispatch.
  let reuseSource = getPrototypeOf(deps.extensions) === null;
  let registered: string | undefined;
  for (let suffix = nextSuffix(filename); suffix; suffix = nextSuffix(suffix)) {
    reuseSource &&= !hasExtensionAccessor(deps.extensions, suffix);
    if (deps.extensions[suffix]) {
      registered = suffix;
      break;
    }
  }
  const key = registered ?? '.js';
  if (registered === undefined) reuseSource &&= !hasExtensionAccessor(deps.extensions, key);
  const hook = deps.extensions[key];
  return {
    key,
    hook,
    reuseSource,
    usesLoaderDefaultJs: registered === undefined && hook === deps.defaultJsExtension,
  };
}

/**
 * Node `findLongestRegisteredExtension` lands on a hook other than the loader's own `.js` one. An
 * accessor counts as one unread: Node reads it once the module is in `require.cache`.
 */
export function hasGuestHook(
  filename: string,
  { extensions, defaultJsExtension }: CjsLoaderDeps,
): boolean {
  if (getPrototypeOf(extensions) !== null) return true; // It may hold accessors too.
  for (let suffix = nextSuffix(filename); suffix; suffix = nextSuffix(suffix)) {
    if (hasExtensionAccessor(extensions, suffix)) return true;
    if (extensions[suffix]) return suffix !== '.js' || extensions[suffix] !== defaultJsExtension;
  }
  return hasExtensionAccessor(extensions, '.js') || extensions['.js'] !== defaultJsExtension;
}

/** Node `findLongestRegisteredExtension`. */
export function registeredExtension(filename: string, { extensions }: CjsLoaderDeps): string {
  for (let suffix = nextSuffix(filename); suffix; suffix = nextSuffix(suffix))
    if (extensions[suffix]) return suffix;
  return '.js';
}

function assertCjsExtensionHook(hook: unknown, key: string): asserts hook is CjsExtensionHook {
  if (typeof hook !== 'function') {
    throw new TypeErrorConstructor(
      `require.extensions[${jsonStringifyPrimordial(key)}] is not a function`,
    );
  }
}

export function executeCjs(
  resolved: ResolvedModule,
  deps: CjsLoaderDeps,
  parent?: CjsModule,
  stagePendingResolved?: (resolved: ResolvedModule) => void,
): Record<string, unknown> {
  const { registry, cjsCache: cache } = deps;
  // A guest cache accessor can edit the file during lookup or publication.
  const stage =
    getPrototypeOf(cache) === null && !objectHasOwn(cache, resolved.id)
      ? stagePendingResolved
      : undefined;
  const cachedHit = cachedExports(cache[resolved.id], registry.get(resolved.id), parent);
  if (cachedHit !== CJS_CACHE_MISS) return cachedHit as Record<string, unknown>;
  // Node: `require.cache` alone decides. A record it no longer holds, still loading included,
  // finishes on its own; this load gets a fresh one.
  registry.invalidate(resolved.id);

  const record = registry.getOrCreate(resolved.id, resolved.kind);
  const asMain = deps.claimMain?.(resolved.id);
  const moduleObject = initialiseCjsRecord(record, deps, asMain === undefined ? parent : null);
  cache[resolved.id] = moduleObject;
  asMain?.onMain(moduleObject);
  record.state = 'loading';
  if (asMain === undefined) attachCjsChild(parent, moduleObject);

  try {
    const selection = selectCjsExtension(resolved.id, deps);

    if (resolved.kind === 'text' && selection.usesLoaderDefaultJs) {
      // Text-asset import (ADR-0067): the module value IS the raw file contents.
      // A replaced `.js` owns Node's otherwise-unregistered suffix fallback.
      moduleObject.exports = resolved.source as unknown as Record<string, unknown>;
      record.loaded = true;
      record.state = 'loaded';
      return record.exports;
    }

    const hook = selection.hook;
    assertCjsExtensionHook(hook, selection.key);
    if (
      selection.reuseSource &&
      (hook === deps.defaultJsExtension || hook === deps.defaultJsonExtension)
    ) {
      // Both defaults consume the source before any guest code can run.
      stage?.(resolved);
    }
    reflectApplyPrimordial(hook, deps.extensions, [moduleObject, resolved.id]);
  } catch (error) {
    // Node: also a newer record, loaded after a guest deleted this one.
    delete cache[resolved.id];
    failCjsRecord(registry, record, error, resolved.id, asMain?.onThrow);
  }

  record.loaded = true;
  record.state = 'loaded';
  return moduleObject.exports;
}

function failCjsRecord(
  registry: ModuleRegistry,
  record: ModuleRecord,
  error: unknown,
  key: string,
  onThrow?: MainClaim['onThrow'],
): never {
  record.state = 'errored';
  // Same rule as the other loader-private fields: recorded, never enumerated.
  Object.defineProperty(record, 'error', {
    value: error,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  detachFailedCjsChild(record.parent ?? undefined, record as CjsModule);
  if (registry.get(key) === record) registry.invalidate(key);
  onThrow?.(error);
  return rethrow(error);
}

function toDynamicImportSpecifier(specifier: unknown): string {
  if (typeof specifier === 'symbol') {
    throw new TypeError('Cannot convert a Symbol value to a string');
  }
  return String(specifier);
}
