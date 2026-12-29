/**
 * Port of Node.js v24.16.0, Copyright Node.js contributors, MIT (`node-cli-info/generated/node.LICENSE`).
 * Loading where a program may stand in: Node's `Module._load`, `_resolveFilename`, `_findPath`,
 * `_resolveLookupPaths`, `prototype.load`, `loadSource` (`cjs/loader.js`), each asking `Module` for the
 * others (ADR-0708; the resolving ones: `cjs-resolution.ts`); under `module.registerHooks()` also `defaultResolve`, `defaultLoadSync`
 * (`esm/resolve.js`, `esm/load.js`) and the CommonJS translator (`esm/translators.js`), as steps over
 * rifty's resolver and records (ADR-0652). In `module-hooks.js`, the file the first of these calls
 * reads (`hooked-loading-file.ts`).
 */
import { Buffer } from '@riftydev/io';
import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { isAbsolute } from '@riftydev/vfs/internal';
import {
  type LoadingMembers,
  type ModuleInstance,
  type ModuleTables,
  isLoaderBuiltin,
} from '../builtins/module.ts';
import { dirname, resolve } from '../builtins/path.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { nodeError } from '../internal/node-validators.ts';
import { URLConstructor, fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { CJS_CACHE_MISS, visibleModule } from './cjs-cache.ts';
import type { Reexport } from './cjs-interop-authority.ts';
import { createCjsResolution } from './cjs-resolution.ts';
import {
  type CjsExtensionHook,
  type CjsExtensions,
  type CjsLoaderDeps,
  compileCjsSource,
  registeredExtension,
} from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { createFindPackageJSON } from './find-package-json.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { fileUrlToVfsPath } from './import-url.ts';
import { parseJsonModule } from './json-module.ts';
import {
  type HookLoadContext,
  type HookLoadResult,
  type HookResolveContext,
  type HookResolveResult,
  type ImportAttributes,
  ModuleHookChains,
} from './module-hooks.ts';
import { filenameToUrl, mainImporter } from './module-url.ts';
import type { CjsModule } from './registry.ts';
import {
  type ModuleKind,
  type ResolvedModule,
  isTextFile,
  isTypeScriptFile,
  nodeExtname,
  packageTypeOf,
} from './resolved-module-read.ts';
import { withConditions } from './resolver-profile.ts';
import type { Resolver } from './resolver.ts';
import type { TypeScriptSources } from './typescript-source.ts';
import { wrappedBody } from './wrapped-body.ts';

const RangeErrorBase = RangeError as unknown as TypeErrorConstructor;
const ErrorBase = Error as unknown as TypeErrorConstructor;
const ERR_UNKNOWN_MODULE_FORMAT = nodeError(
  RangeErrorBase,
  'ERR_UNKNOWN_MODULE_FORMAT',
  (_: Error, format: unknown, url: string) => `Unknown module format: ${format} for URL ${url}`,
);
const ERR_UNSUPPORTED_ESM_URL_SCHEME = nodeError(
  ErrorBase,
  'ERR_UNSUPPORTED_ESM_URL_SCHEME',
  (_: Error, protocol: string) =>
    `Only URLs with a scheme in: ${
      protocol === 'https:' || protocol === 'http:' ? 'file and data' : 'file, data, and node'
    } are supported by the default ESM loader. Received protocol '${protocol}'`,
);
const ERR_UNSUPPORTED_RESOLVE_REQUEST = nodeError(
  TypeError,
  'ERR_UNSUPPORTED_RESOLVE_REQUEST',
  (_: Error, specifier: string, parent: string) =>
    `Failed to resolve module specifier "${specifier}" from "${parent}": Invalid relative URL or base scheme is not hierarchical.`,
);
const ERR_INVALID_URL = nodeError(
  TypeError,
  'ERR_INVALID_URL',
  (self: Error & { input?: string }, input: string) => {
    self.input = input;
    return 'Invalid URL';
  },
);

/** What Node keeps on a CommonJS module between its resolution and its `_compile`. */
interface CjsLoadState {
  url?: string | undefined;
  format?: string | null | undefined;
  source?: string | undefined;
  /** Node keeps the source with the module: `load` hooks gave it, or it was read ahead. */
  kept?: boolean;
}

export interface HookedLoadingSeams {
  readonly vfs: LinkResolvingFsSync;
  readonly resolver: Resolver;
  readonly typeScript: TypeScriptSources;
  deps(): CjsLoaderDeps;
  readonly Module: (new (
    id: string,
    parent?: ModuleInstance | null,
  ) => ModuleInstance) &
    ModuleTables;
  loadBuiltin(id: string): Record<string, unknown>;
  /** For the loader itself: the program has not loaded it (`builtin-names.ts`). */
  ownBuiltin(id: string): Record<string, unknown>;
  /** What `require` answers for a filename it has loaded, else `CJS_CACHE_MISS`. */
  required(filename: string, parent: CjsModule | undefined): unknown;
  /** A fresh CommonJS record of `filename`, loaded by `load`. */
  execute(
    filename: string,
    load: CjsExtensionHook,
    parent: CjsModule | undefined,
    isMain: boolean,
  ): unknown;
  /** The text the process's main runs instead of its file's (`twin-substitution.ts`). */
  mainSource(filename: string): string | undefined;
  /** A module `import` has loaded, past the hooks. */
  readImported(place: ResolvedModule): ResolvedModule | undefined;
  /** Puts a JSON file's value in `require.cache`. */
  loadJson(resolved: ResolvedModule): void;
  /** Reads a CommonJS module's export names, its re-exports' included. */
  staticNames(resolved: ResolvedModule): void;
  /** `_load` with a parent, before it resolves. */
  requested(directory: string, request: unknown): void;
}

export interface HookedLoading extends LoadingMembers {
  /** Whether any hook was ever registered. */
  readonly active: boolean;
  register(hooks: unknown): object;
  /** `import`: resolves and loads; `parentURL` undefined for the process's entry. */
  import(
    specifier: string,
    parentURL: string | undefined,
    attributes?: ImportAttributes,
  ): ResolvedModule;
  resolveImport(
    specifier: string,
    parentURL: string | undefined,
    attributes?: ImportAttributes,
  ): HookResolveResult;
  /** `import.meta.resolve`: what is not there has its URL. */
  metaResolve(specifier: string, parentURL: string): string;
  /** `require.resolve`. */
  requireResolve(request: string, parent: CjsModule, options: unknown): string;
  /** `source` with what a written `Module.wrapper` or `Module.wrap` adds. */
  wrappedBody(source: string, filename: string): string;
  /** Node's `relativeResolveCache` has this request of a module in `parent`'s directory. */
  remembers(parent: ModuleInstance, request: string): boolean;
  /** The text and format `require`'s default extension handler compiles. */
  loadSource(
    module: CjsModule,
    filename: string,
    json?: boolean,
  ): { readonly source: string; readonly format: string | undefined };
  /** How the CommonJS or data module a load hook answered to `import` runs. */
  importedExtensions(resolved: ResolvedModule): CjsExtensions;
  /** What the `_load` that runs this CommonJS file of an `import` gets: the hooks have answered for it. */
  importedOptions(resolved: ResolvedModule): object;
  /** The module a CommonJS module loaded under hooks re-exports; null where Node reads no names. */
  reexport(specifier: string, from: ResolvedModule): Reexport | null;
  invalidate(id?: string): void;
}

const NO_ATTRIBUTES: ImportAttributes = Object.freeze({});
let conditionsFor: readonly string[] | undefined;
let importConditions: readonly string[];
let requireConditions: readonly string[];

/** Node's lists in Node's order, `--conditions` included. */
function defaultConditions(route: 'import' | 'require'): readonly string[] {
  const user = nodeStartupOptions().conditions;
  if (user !== conditionsFor) {
    conditionsFor = user;
    importConditions = Object.freeze(['node', 'import', 'module-sync', 'node-addons', ...user]);
    requireConditions = Object.freeze(['require', 'node', 'node-addons', ...user, 'module-sync']);
  }
  return route === 'import' ? importConditions : requireConditions;
}

function underConditions<T>(given: unknown, route: 'import' | 'require', run: () => T): T {
  if (given === undefined || given === defaultConditions(route)) return run();
  if (!Array.isArray(given))
    throw invalidArgValue(
      route === 'import' ? 'conditions' : 'context.conditions',
      given,
      'expected an array',
    );
  return withConditions(given as readonly string[], run);
}

const parseUrl = (text: string, base?: string): URL | undefined => {
  try {
    return new URLConstructor(text, base);
  } catch {
    return undefined;
  }
};
const ERR_INTERNAL_ASSERTION = nodeError(
  ErrorBase,
  'ERR_INTERNAL_ASSERTION',
  () =>
    'This is caused by either a bug in Node.js or incorrect usage of Node.js internals.\nPlease open an issue with this stack trace at https://github.com/nodejs/node/issues\n',
);
/** Node reads the answer of a replaced `_resolveFilename` by its `toString()`. */
const plain = (filename: string): string => (filename as { toString(): string }).toString();
const isPathLike = (specifier: string): boolean => /^(?:\/|\.\.?(?:\/|$))/.test(specifier);

const urlToPath = (url: string): string => fileUrlToVfsPath(url);

/** Node `convertURLToCJSFilename`. */
function urlToFilename(url: string): string {
  if (url.startsWith('node:') && isLoaderBuiltin(url.slice(5))) return url.slice(5);
  return url.startsWith('file://') ? urlToPath(url) : url;
}

/** The TypeScript format Node names a file by; null: its text tells `module` from `commonjs`. */
function typeScriptFormat(path: string, type: string | undefined): string | null | undefined {
  if (!isTypeScriptFile(path)) return undefined;
  if (path.endsWith('.mts')) return 'module-typescript';
  if (path.endsWith('.cts')) return 'commonjs-typescript';
  return type === 'module' || type === 'commonjs' ? `${type}-typescript` : null;
}
const isTypeScriptFormat = (format: string): boolean => format.endsWith('typescript');

/** Node `defaultGetFormatWithoutErrors` of a file: null where only its text tells. */
function importFormatByName(path: string, type: string | undefined): string | null | undefined {
  const typed = type === 'module' || type === 'commonjs' ? type : null;
  if (path.endsWith('.mjs')) return 'module';
  if (path.endsWith('.cjs')) return 'commonjs';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.js')) return typed;
  const typeScript = typeScriptFormat(path, type);
  if (typeScript !== undefined) return typeScript;
  if (path.endsWith('.wasm')) return 'wasm';
  return nodeExtname(path) === '' ? typed : undefined;
}

/** The format Node's extension handlers name to `_compile`; undefined: by the text's syntax. */
function requireFormatByName(path: string, type: string | undefined): string | undefined {
  if (path.endsWith('.cjs')) return 'commonjs';
  if (path.endsWith('.mjs')) return 'module';
  if (path.endsWith('.js')) return type === 'module' || type === 'commonjs' ? type : undefined;
  const typeScript = typeScriptFormat(path, type);
  return typeScript === null ? 'typescript' : typeScript;
}

const KIND_FORMAT: Partial<Record<ModuleKind, string>> = {
  esm: 'module',
  cjs: 'commonjs',
  json: 'json',
  text: 'text',
  wasm: 'wasm',
};
const FORMAT_KIND: Readonly<Record<string, ModuleKind>> = {
  __proto__: null as never,
  module: 'esm',
  'module-typescript': 'esm',
  commonjs: 'cjs',
  'commonjs-typescript': 'cjs',
  json: 'json',
  text: 'text',
  wasm: 'wasm',
  builtin: 'builtin',
};
const withoutBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/** `loadedBy`: by {@link memo}, the file `require`'s short way loaded for a request. */
export function createHookedLoading(
  seams: HookedLoadingSeams,
  loadedBy: Pick<Map<string, string>, 'get' | 'delete'>,
): HookedLoading {
  const { vfs, resolver, typeScript } = seams;
  const hooks = new ModuleHookChains();
  const states = new WeakMap<object, CjsLoadState>();
  /** Node `relativeResolveCache`: a second `require` of the same request from the same directory asks nobody. */
  const required = new Map<string, string>();
  /** The modules hooks have loaded for `import`, by URL (Node `loadCache`). */
  const loaded = new Map<string, ResolvedModule>();
  /** CommonJS files read for `import` or for a re-exporting importer's names, not run yet. */
  const readAhead = new Map<string, CjsLoadState>();

  const typeOf = (path: string, route?: 'import' | 'require'): string | undefined => {
    const scope = isAbsolute(path) ? resolver.scopeOf(path) : null;
    return route ? packageTypeOf(scope, path, route) : scope?.pkg.type;
  };
  /** A module is its real path; a twin's (`twin-substitution.ts`) is where the twin redirects. */
  const realPath = (path: string): string =>
    resolver.hasTwins ? resolver.readResolved(path).id : vfs.realpathSync(path);

  /** A URL that names no file is read as Node reads it: a path from the cwd, its error included. */
  const readBytes = (path: string): Uint8Array => {
    const file = resolve(path);
    return isAbsolute(path) || vfs.statSyncOrNull(file)?.isFile
      ? vfs.readFileBytesSync(file)
      : readAsNode(path);
  };
  const readAsNode = (path: string): Uint8Array =>
    (seams.ownBuiltin('node:fs') as { readFileSync(path: string): Uint8Array }).readFileSync(path);

  const { Module } = seams;
  const defaults: ReadonlySet<string> = new Set(defaultConditions('require'));
  const { _resolveFilename, _findPath, _resolveLookupPaths } = createCjsResolution(
    Module,
    resolver,
    // As `require`: a file found keeps its real path.
    (path) => (resolver.hasTwins ? realPath(path) : resolver.realFile(path)),
    defaults,
  );

  interface Resolved {
    readonly filename: string;
    readonly url?: string | undefined;
    readonly format?: string | null | undefined;
  }
  /**
   * Node `resolveForCJSWithHooks`; `asked`: the options of a `require.resolve`; `passed`: by a file
   * `import` has taken through the hooks.
   */
  function resolveCjs(
    request: string,
    parent: ModuleInstance | null | undefined,
    isMain: boolean,
    asked?: unknown,
    passed = false,
  ): Resolved {
    const step = (specifier: string, options: unknown): Resolved => {
      if (asked === undefined && `${specifier}`.startsWith('node:')) {
        // An unknown one throws here.
        resolver.resolvePath(specifier, { fromFile: '/', esm: false });
        return { filename: specifier.slice(5), url: specifier, format: 'builtin' };
      }
      return { filename: plain(Module._resolveFilename(specifier, parent, isMain, options)) };
    };
    if (passed || !hooks.resolves) return step(request, asked);
    const parentURL = parent
      ? (states.get(parent)?.url ?? (parent.filename ? filenameToUrl(parent.filename) : undefined))
      : undefined;
    const conditions = defaultConditions('require');
    const { url, format } = hooks.resolve(
      request,
      { parentURL, importAttributes: undefined, conditions },
      (specifier: string, context: HookResolveContext) => {
        const own = context.conditions;
        if (own !== undefined && !Array.isArray(own))
          throw invalidArgValue('context.conditions', own, 'expected an array');
        const { filename, ...result } = step(specifier, {
          __proto__: null,
          paths: (asked as { paths?: unknown } | undefined)?.paths,
          conditions: own === undefined || own === conditions ? defaults : new Set(own),
        });
        return {
          __proto__: null,
          url: result.url ?? filenameToUrl(filename),
          format: result.format,
        };
      },
    );
    return { filename: urlToFilename(url), url, format };
  }

  /** Node `getDefaultLoad`: the text only, a format is found once the chain has run. */
  const requireStep =
    (url: string, filename: string) => (from: string, context: HookLoadContext) => {
      const { format } = context;
      const path = from === url ? filename : urlToFilename(from);
      if (format === 'builtin') return { source: null, format };
      if (format != null && !(FORMAT_KIND[format] || isTypeScriptFormat(format)))
        throw new ERR_UNKNOWN_MODULE_FORMAT(format, filenameToUrl(path));
      const twin = resolver.hasTwins ? resolver.readResolved(path) : undefined;
      const own = twin?.twinCandidate ? twin.source : seams.mainSource(path);
      const source = own ?? new TextDecoder('utf-8', { ignoreBOM: true }).decode(readBytes(path));
      return { source, format };
    };

  const loadCjs = (url: string, filename: string, format: string | null | undefined) =>
    hooks.load(
      url,
      { format, importAttributes: undefined, conditions: defaultConditions('require') },
      requireStep(url, filename),
      'require',
    );

  /** Node `loadSource`. */
  function readState(state: CjsLoadState, filename: string): CjsLoadState {
    if (state.source !== undefined) return state;
    state.url ??= filenameToUrl(filename);
    state.kept = hooks.loads;
    const result = loadCjs(state.url, filename, state.format);
    if (result.format !== undefined) state.format = result.format;
    state.source = result.source as string;
    return state;
  }

  /** Node `loadBuiltinWithHooks`: the builtin, or what a load hook answers in its place. */
  function builtinOr(
    name: string,
    url: string,
    format: string | null | undefined,
  ): { readonly exports: unknown } | { readonly given: HookLoadResult } {
    const given = loadCjs(url, name, format || 'builtin');
    if (given.format && given.format !== 'builtin') return { given };
    return { exports: seams.loadBuiltin(name.startsWith('node:') ? name : `node:${name}`) };
  }

  const memo = (parent: ModuleInstance, request: string): string =>
    `${(parent as unknown as CjsModule).path}\0${request}`;
  const load: LoadingMembers['_load'] = (request, parent, isMain = false, options = undefined) => {
    const owner = parent as CjsModule | undefined;
    if (parent) {
      seams.requested(`${(parent as { path?: unknown }).path}`, request);
      const again = memo(parent, request);
      const before = required.get(again) ?? loadedBy.get(again);
      if (before !== undefined) {
        const cached = seams.required(before, owner);
        if (cached !== CJS_CACHE_MISS) return cached;
        required.delete(again);
        loadedBy.delete(again);
      }
    }
    const { shouldSkipModuleHooks } = Object(options) as { shouldSkipModuleHooks?: unknown };
    const { filename, url, format } = resolveCjs(
      request,
      parent,
      isMain,
      undefined,
      !!shouldSkipModuleHooks,
    );
    const state: CjsLoadState = { ...readAhead.get(filename), url };
    if (format !== undefined) state.format = format;
    const early = request === url && url.startsWith('node:');
    if (!early) {
      const cached = seams.required(filename, owner);
      if (cached !== CJS_CACHE_MISS) return cached;
    }
    // `node:` in an answer is a file's name in Node.
    if (early || (isLoaderBuiltin(filename) && (url || !filename.startsWith('node:')))) {
      const builtin = builtinOr(filename, url ?? `node:${filename}`, format);
      if ('exports' in builtin) return builtin.exports;
      state.format = builtin.given.format;
      state.source = builtin.given.source as string;
    }
    const again = parent ? memo(parent, request) : undefined;
    if (again !== undefined) required.set(again, filename);
    let ran = false;
    try {
      const exports = seams.execute(
        filename,
        (module, file) => {
          states.set(module, state);
          // As Node's `new Module` leaves it to `load`.
          (module as { filename: string | null }).filename = null;
          (module as unknown as ModuleInstance & LoadingMembers).load(file);
        },
        owner,
        isMain,
      );
      ran = true;
      return exports;
    } finally {
      // No `catch`: where it was thrown would be here.
      if (!ran && again !== undefined) required.delete(again);
      readAhead.delete(filename);
    }
  };

  /** What rifty's own handler does not: a text file's value is its text (ADR-0067), a name of no file. */
  function loadsOwn(module: ModuleInstance, filename: string, extension: string): boolean {
    const { defaultJsExtension, defaultJsonExtension } = seams.deps();
    // Not read: it may be a getter, which Node reads once.
    const handler = Object.getOwnPropertyDescriptor(Module._extensions, extension)?.value;
    if (handler !== defaultJsExtension && handler !== defaultJsonExtension) return false;
    if (!isAbsolute(filename)) {
      // Of a replaced `_resolveFilename`: Node reads it from the cwd and keeps the name.
      const source = withoutBom(readText(filename));
      if (extension === '.json') module.exports = parseJsonModule(source, filename);
      else (module as unknown as CjsModule)._compile(source, filename);
      return true;
    }
    if (vfs.statSyncOrNull(filename) === null) readAsNode(filename);
    if (extension !== '.js' || !isTextFile(filename)) return false;
    module.exports = readText(filename);
    return true;
  }

  function loadModule(this: ModuleInstance, filename: string): void {
    if (this.loaded) throw new ERR_INTERNAL_ASSERTION();
    this.filename ??= filename;
    this.paths ??= Module._nodeModulePaths(dirname(filename));
    const format = states.get(this)?.format;
    let extension = format === 'json' ? '.json' : '.js';
    if (format === 'addon') extension = '.node';
    else if (format === undefined) extension = registeredExtension(filename, seams.deps());
    if (hooks.active || !loadsOwn(this, filename, extension))
      (Module._extensions[extension] as CjsExtensionHook).call(
        Module._extensions,
        this as unknown as CjsModule,
        filename,
      );
    this.loaded = true;
  }

  const importStep = (specifier: string, context: HookResolveContext) => {
    const { parentURL } = context;
    const parent = parentURL === undefined ? undefined : parseUrl(String(parentURL));
    if (!isLoaderBuiltin(specifier) || specifier.startsWith('node:')) {
      const parsed = isPathLike(specifier) ? parseUrl(specifier, parentURL) : parseUrl(specifier);
      if (parsed?.protocol === 'data:') return { __proto__: null, url: parsed.href };
      if (parsed?.protocol === 'node:') return { __proto__: null, url: specifier };
      if (parsed !== undefined && parsed.protocol !== 'file:')
        return { __proto__: null, url: parsed.href, format: null };
      if (parsed === undefined && parent?.protocol !== 'file:') {
        if (isPathLike(specifier))
          throw new ERR_UNSUPPORTED_RESOLVE_REQUEST(specifier, String(parentURL));
        throw new ERR_INVALID_URL(specifier);
      }
    }
    // Without a parent: the process's main, by its URL.
    const exact = parentURL === undefined;
    const fromFile = parent?.protocol === 'file:' ? urlToPath(parent.href) : mainImporter();
    const target = underConditions(context.conditions, 'import', () =>
      resolver.resolvePath(specifier, { fromFile, esm: true, exact }),
    );
    if (target.kind === 'builtin') return { __proto__: null, url: target.id, format: 'builtin' };
    const path = realPath(target.path);
    return {
      __proto__: null,
      url: fileURLFromResolvedPath(path).href + (target.suffix ?? ''),
      format: importFormatByName(path, typeOf(path, 'import')),
    };
  };

  const resolveImport = (
    specifier: string,
    parentURL: string | undefined,
    attributes: ImportAttributes = NO_ATTRIBUTES,
  ): HookResolveResult =>
    hooks.resolve(
      specifier,
      {
        parentURL,
        importAttributes: Object.freeze(attributes),
        conditions: defaultConditions('import'),
      },
      importStep,
    );

  function metaResolve(specifier: string, parentURL: string): string {
    try {
      return resolveImport(specifier, parentURL).url;
    } catch (error) {
      const { code, url } = Object(error);
      if (url && (code === 'ERR_MODULE_NOT_FOUND' || code === 'ERR_UNSUPPORTED_DIR_IMPORT'))
        return url;
      throw error;
    }
  }

  function importHooked(
    specifier: string,
    parentURL: string | undefined,
    attributes: ImportAttributes = NO_ATTRIBUTES,
  ): ResolvedModule {
    const { url, format, importAttributes } = resolveImport(specifier, parentURL, attributes);
    const known = loaded.get(url);
    if (known !== undefined) return known;
    const parsed = parseUrl(url);
    if (parsed === undefined) throw new ERR_INVALID_URL(url);
    const place = placeOf(url, parsed);
    const earlier = seams.readImported(place);
    if (earlier !== undefined) return earlier;
    const resolved = loadImport(url, place, format, importAttributes ?? attributes);
    loaded.set(url, resolved);
    if (resolved.kind === 'cjs') seams.staticNames(resolved);
    // Node's JSON translator: a file's value is in `require.cache` before anything runs.
    if (resolved.kind === 'json') seams.loadJson(resolved);
    return resolved;
  }

  /** A file's path and query; else the URL is the module's id and name. */
  function placeOf(url: string, { protocol, search, hash }: URL): ResolvedModule {
    const empty = { source: '', packageRoot: null };
    if (protocol !== 'file:') {
      const kind = protocol === 'node:' ? 'builtin' : 'esm';
      return { ...empty, id: url, url, kind };
    }
    return { ...empty, id: urlToPath(url), suffix: search + hash || undefined, url, kind: 'esm' };
  }

  function loadImport(
    url: string,
    place: ResolvedModule,
    named: string | null | undefined,
    importAttributes: ImportAttributes,
  ): ResolvedModule {
    /** What rifty itself read, for a chain that leaves it as it is. */
    let own: { readonly module: ResolvedModule; format: string; text: string } | undefined;
    const step = (from: string, context: HookLoadContext) => {
      const at = parseUrl(from);
      if (at === undefined) throw new ERR_INVALID_URL(from);
      if (at.protocol === 'data:') {
        throw new ModuleLoadError(
          'UNSUPPORTED_PROTOCOL',
          from,
          `Protocol in '${from}' is not supported in M2.`,
          from,
        );
      }
      if (at.protocol !== 'file:' && at.protocol !== 'node:')
        throw new ERR_UNSUPPORTED_ESM_URL_SCHEME(at.protocol);
      const result = (format: string, source: Buffer | null) => ({
        __proto__: null,
        format,
        responseURL: from,
        source,
        shouldBeReloadedByCJSLoader: format === 'commonjs',
      });
      if (at.protocol === 'node:') return result(context.format ?? 'builtin', null);
      const path = urlToPath(from);
      const read = resolver.readResolved(path, context.format == null ? 'import' : 'require');
      let { format } = context;
      if (format == null) {
        refuseImportFormat({ ...read, kind: read.kind === 'wasm' ? 'esm' : read.kind });
        const { kind } = typeScript.read(read, 'import');
        format = `${KIND_FORMAT[kind]}${read.typescript ? '-typescript' : ''}`;
      }
      const source = read.twinCandidate ? Buffer.from(read.source) : Buffer.from(readBytes(path));
      own = { module: read, format, text: new TextDecoder().decode(source) };
      return result(format, source);
    };
    const result = hooks.load(
      url,
      { format: named, importAttributes, conditions: defaultConditions('import') },
      step,
      'import',
    );
    const { format, source } = result;
    const kind = format == null ? undefined : FORMAT_KIND[format];
    if (kind === undefined) throw new ERR_UNKNOWN_MODULE_FORMAT(format, url);
    if (kind === 'builtin') return place;
    const text = source == null ? readText(place.id) : String(source);
    const asRead =
      own !== undefined && own.format === format && own.text === withoutBom(text)
        ? own.module
        : undefined;
    const module: ResolvedModule = {
      ...place,
      ...(asRead && { packageRoot: asRead.packageRoot, packageType: asRead.packageType }),
      kind,
      source: importedText(kind, text),
      hooked: kind === 'cjs' && !result.shouldBeReloadedByCJSLoader && source != null,
      typescript: isTypeScriptFormat(format as string),
    };
    return typeScript.read(module, 'import');
  }

  const importedText = (kind: ModuleKind, text: string): string => {
    if (kind === 'json') return withoutBom(text);
    return kind === 'esm' ? withoutBom(text).replace(/^#![^\n]*/, '') : text;
  };

  const readText = (path: string): string => new TextDecoder().decode(readBytes(path));

  return {
    get active() {
      return hooks.active;
    },
    register: (given) => hooks.register(given),
    import: importHooked,
    resolveImport,
    metaResolve,
    _load: load,
    _resolveFilename,
    _findPath,
    _resolveLookupPaths,
    load: loadModule,
    findPackageJSON: createFindPackageJSON(
      seams,
      parseUrl,
      (text) => {
        throw new ERR_INVALID_URL(text);
      },
      (specifier, parentURL) =>
        importStep(specifier, {
          parentURL,
          importAttributes: NO_ATTRIBUTES,
          conditions: defaultConditions('import'),
        }).url,
    ),
    requireResolve(request, parent, options) {
      const { url, filename } = resolveCjs(request, parent, false, options ?? {});
      return url === request && url.startsWith('node:') ? url : filename;
    },
    wrappedBody: (source, filename) => wrappedBody(seams.Module, source, filename),
    remembers: (parent, request) => required.has(memo(parent, request)),
    loadSource(module, filename, json) {
      const state = states.get(module) ?? {};
      states.set(module, state);
      // Node's `.js` handler reads the package.json of a file a hook named the format of too.
      const type = json ? undefined : typeOf(filename, 'require');
      if (state.format === undefined) {
        state.format = json ? 'json' : requireFormatByName(filename, type);
      }
      const { source, format } = readState(state, filename);
      const text = source as string;
      return { source: format === 'json' ? withoutBom(text) : text, format: format ?? undefined };
    },
    importedExtensions(resolved) {
      const { source, kind } = resolved;
      const run: CjsExtensionHook = (module, filename) => {
        readAhead.delete(filename);
        const deps = seams.deps();
        if (kind === 'json') module.exports = parseJsonModule(source, filename) as never;
        else if (kind === 'text') module.exports = source as never;
        else if (resolved.hooked) {
          const script = source.replace(/^\uFEFF?#!.*/, '');
          compileCjsSource(module, script, filename, deps);
        } else {
          states.set(module, { source, format: 'commonjs' });
          const key = registeredExtension(filename, deps);
          (deps.extensions[key] as CjsExtensionHook).call(deps.extensions, module, filename);
        }
      };
      return Object.assign(Object.create(null), { '.js': run });
    },
    importedOptions({ id, source }) {
      readAhead.set(id, { source });
      return { __proto__: null, shouldSkipModuleHooks: true };
    },
    reexport(specifier, from) {
      let target: Resolved;
      try {
        const parent = new Module(from.id);
        parent.filename = from.id;
        parent.paths = Module._nodeModulePaths(dirname(from.id));
        target = resolveCjs(specifier, parent, false);
      } catch {
        // Node skips a re-export it cannot resolve; a failed load is the import's error. A native
        // package without a WASM twin is skipped too: Node loads the file, and its `require`, where
        // reached, names the gap.
        return null;
      }
      const { url, format, filename: id } = target;
      const script = registeredExtension(id, seams.deps()) === '.js';
      if (format !== 'commonjs' && (isLoaderBuiltin(id) || !script)) return null;
      const read = (): ResolvedModule => {
        const shown = visibleModule(seams.deps().cjsCache, id);
        const ran = shown && states.get(shown);
        const state = ran?.kept ? ran : readState({ url, format }, id);
        if (!shown) readAhead.set(id, { ...state, kept: true });
        const kind = state.format === 'module' ? 'esm' : 'cjs';
        return { id, kind, source: state.source as string, packageRoot: null, hooked: false };
      };
      return { id, read };
    },
    invalidate(id) {
      // As the resolver's caches: not told apart by module.
      for (const key of Object.keys(Module._pathCache)) delete Module._pathCache[key];
      if (id === undefined) {
        for (const map of [required, loaded, readAhead]) map.clear();
        return;
      }
      for (const [url, module] of loaded) if (module.id === id) loaded.delete(url);
      for (const [key, filename] of required) if (filename === id) required.delete(key);
      readAhead.delete(id);
    },
  };
}
