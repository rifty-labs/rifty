/**
 * Loading once `module.registerHooks()` has registered a hook: Node v24.16.0's `Module._load`,
 * `loadSource` (`cjs/loader.js`), `defaultResolve`, `defaultLoadSync` (`esm/resolve.js`,
 * `esm/load.js`) and the CommonJS translator (`esm/translators.js`), as steps over rifty's resolver
 * and records (ADR-0652). Before, the loader asks `ModuleHookChains.active` and never comes here.
 */
import { Buffer, NotImplementedError } from '@riftydev/io';
import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import { isAbsolute, joinPath } from '@riftydev/vfs/internal';
import { isLoaderBuiltin } from '../builtins/module.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { invalidArgValue } from '../internal/node-received.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { nodeError } from '../internal/node-validators.ts';
import { URLConstructor, fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { CJS_CACHE_MISS } from './cjs-cache.ts';
import {
  type CjsExtensionHook,
  type CjsExtensions,
  type CjsLoaderDeps,
  type CjsRequire,
  assertNotTsCjs,
  compileCjsSource,
  registeredExtension,
} from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { fileUrlToVfsPath } from './import-url.ts';
import type {
  HookLoadContext,
  HookLoadResult,
  HookResolveContext,
  HookResolveResult,
  ImportAttributes,
  ModuleHookChains,
} from './module-hooks.ts';
import type { CjsModule } from './registry.ts';
import type { RequireResolve } from './require-resolve.ts';
import { type ModuleKind, type ResolvedModule, nodeExtname } from './resolved-module-read.ts';
import { withConditions } from './resolver-profile.ts';
import type { Resolver } from './resolver.ts';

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
}

export interface HookedLoadingSeams {
  readonly hooks: ModuleHookChains;
  readonly vfs: LinkResolvingFsSync;
  readonly resolver: Resolver;
  deps(): CjsLoaderDeps;
  loadBuiltin(id: string): Record<string, unknown>;
  /** What `require` answers for a filename it has loaded, else `CJS_CACHE_MISS`. */
  required(filename: string, parent: CjsModule | undefined): unknown;
  /** A fresh CommonJS record of `filename`, loaded by `load`; as the process's main with `onMain`. */
  execute(
    filename: string,
    load: CjsExtensionHook,
    parent: CjsModule | undefined,
    onMain: MainInstaller | undefined,
  ): unknown;
  /** The text the process's main runs instead of its file's (`twin-substitution.ts`). */
  mainSource(filename: string): string | undefined;
  /** Whether `import` has loaded this module. */
  imported(id: string): boolean;
  /** Whether what `import` gave of this file is `require`'s record, still in `require.cache`. */
  sharedWithRequire(id: string): boolean;
  /** A file `import` has loaded, past the hooks. */
  readImported(path: string): ResolvedModule;
  /** What `require` returns for a module `import` resolved. */
  requireImported(resolved: ResolvedModule): unknown;
  /** Reads a CommonJS module's export names, its re-exports' included. */
  staticNames(resolved: ResolvedModule): void;
}

type MainInstaller = (module: CjsModule) => void;

/** The filename of a request, from wherever it is asked (`require`, `Module._load`). */
export type LocateFile = (request: string) => string;

export interface HookedLoading {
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
  require(
    request: string,
    parent: CjsModule | undefined,
    locate: LocateFile,
    onMain?: MainInstaller,
  ): unknown;
  /** `require.resolve`. */
  resolveFilename(request: string, parent: CjsModule | undefined, locate: LocateFile): string;
  locateFrom(from: string, lookup?: () => Iterable<string> | undefined): LocateFile;
  /** Files `require` loaded before the hooks were registered, by `<directory>\0<request>`. */
  required(entries: Iterable<readonly [string, string]>): void;
  /** The text and format `require`'s default extension handler compiles. */
  loadSource(
    module: CjsModule,
    filename: string,
  ): { readonly source: string; readonly format: string | undefined };
  /** How the CommonJS or data module a load hook answered to `import` runs. */
  importedExtensions(resolved: ResolvedModule): CjsExtensions;
  /** The module a CommonJS module loaded under hooks re-exports; null where Node reads no names. */
  reexport(specifier: string, from: ResolvedModule): ResolvedModule | null;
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
    importConditions = ['node', 'import', 'module-sync', 'node-addons', ...user];
    requireConditions = ['require', 'node', 'node-addons', ...user, 'module-sync'];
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
const isPathLike = (specifier: string): boolean => /^(?:\/|\.\.?(?:\/|$))/.test(specifier);

/** Node `convertCJSFilenameToURL`. */
export function filenameToUrl(filename: string): string {
  const name = filename.startsWith('node:') ? filename.slice(5) : filename;
  if (isLoaderBuiltin(name)) return `node:${name}`;
  return isAbsolute(filename) ? fileURLFromResolvedPath(filename).href : filename;
}

/** The module's own URL. */
export const moduleUrl = ({ id, url }: ResolvedModule): string => url ?? filenameToUrl(id);

const urlToPath = (url: string): string => fileUrlToVfsPath(url, url);

/** Node `convertURLToCJSFilename`. */
function urlToFilename(url: string): string {
  if (url.startsWith('node:') && isLoaderBuiltin(url.slice(5))) return url.slice(5);
  return url.startsWith('file://') ? urlToPath(url) : url;
}

/** The TypeScript format Node names a file by; null: its text tells `module` from `commonjs`. */
function typeScriptFormat(path: string, type: string | undefined): string | null | undefined {
  if (path.endsWith('.mts')) return 'module-typescript';
  if (path.endsWith('.cts')) return 'commonjs-typescript';
  if (!path.endsWith('.ts')) return undefined;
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

export function createHookedLoading(seams: HookedLoadingSeams): HookedLoading {
  const { hooks, vfs, resolver } = seams;
  const states = new WeakMap<object, CjsLoadState>();
  /** Node `relativeResolveCache`: a second `require` of the same request from the same directory asks no hook. */
  const required = new Map<string, string>();
  /** The modules hooks have loaded for `import`, by URL (Node `loadCache`). */
  const loaded = new Map<string, ResolvedModule>();
  /** The URL each file `import` loaded under hooks has: rifty keeps one instance of a file. */
  const urls = new Map<string, string>();
  /** CommonJS files read for a re-exporting importer's names, not run yet. */
  const readAhead = new Map<string, CjsLoadState>();
  const reexports = new Map<string, ResolvedModule | null>();

  const typeOf = (path: string): string | undefined =>
    isAbsolute(path) ? resolver.scopeOf(path)?.pkg.type : undefined;
  /** A module is its real path; a twin's (`twin-substitution.ts`) is where the twin redirects. */
  const realPath = (path: string): string =>
    resolver.hasTwins ? resolver.readResolved(path).id : vfs.realpathSync(path);

  /** A URL that names no file is read as Node reads it: a path from the cwd, its error included. */
  const readBytes = (path: string): Uint8Array => {
    if (isAbsolute(path)) return vfs.readFileBytesSync(path);
    const fs = seams.loadBuiltin('node:fs') as { readFileSync(path: string): Uint8Array };
    return fs.readFileSync(path);
  };

  const locateFrom =
    (from: string, lookup?: () => Iterable<string> | undefined): LocateFile =>
    (request) => {
      const target = resolver.resolvePath(request, {
        // Node's `path.resolve` of a filename that is no path.
        fromFile: isAbsolute(from) ? from : joinPath(getProcessCwd(), '[module]'),
        esm: false,
        lookup: lookup?.(),
      });
      if (target.kind !== 'builtin') return realPath(target.path);
      return request.startsWith('node:') ? request : target.id.slice(5);
    };

  function resolveCjs(
    request: string,
    parent: CjsModule | undefined,
    locate: LocateFile,
    loads: boolean,
  ): HookResolveResult {
    const conditions = defaultConditions('require');
    const parentURL = parent
      ? (states.get(parent)?.url ?? (parent.filename ? filenameToUrl(parent.filename) : undefined))
      : undefined;
    return hooks.resolve(
      request,
      { parentURL, importAttributes: undefined, conditions },
      (specifier: string, context: HookResolveContext) => {
        if (loads && specifier.startsWith('node:')) {
          resolver.resolvePath(specifier, { fromFile: '/', esm: false });
          return { __proto__: null, url: specifier, format: 'builtin' };
        }
        const filename = underConditions(context.conditions, 'require', () => locate(specifier));
        return { __proto__: null, url: filenameToUrl(filename), format: undefined };
      },
    );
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

  function requireHooked(
    request: string,
    parent: CjsModule | undefined,
    locate: LocateFile,
    onMain?: MainInstaller,
  ): unknown {
    const again = parent && `${parent.path}\0${request}`;
    const before = again === undefined ? undefined : required.get(again);
    if (before !== undefined) {
      const cached = seams.required(before, parent);
      if (cached !== CJS_CACHE_MISS) return cached;
      required.delete(again as string);
    }
    const { url, format } = resolveCjs(request, parent, locate, true);
    const filename = urlToFilename(url);
    const state: CjsLoadState = { ...readAhead.get(filename), url };
    if (format !== undefined) state.format = format;
    const early = request === url && url.startsWith('node:');
    if (!early) {
      const cached = seams.required(filename, parent);
      if (cached !== CJS_CACHE_MISS) return cached;
    }
    if (early || isLoaderBuiltin(filename)) {
      const builtin = builtinOr(filename, url, format);
      if ('exports' in builtin) return builtin.exports;
      state.format = builtin.given.format;
      state.source = builtin.given.source as string;
    }
    if (again !== undefined) required.set(again, filename);
    try {
      return seams.execute(
        filename,
        (module, file) => {
          states.set(module, state);
          const { extensions } = seams.deps();
          let key = state.format === 'json' ? '.json' : '.js';
          if (state.format === 'addon') key = '.node';
          else if (state.format === undefined) key = registeredExtension(file, seams.deps());
          (extensions[key] as CjsExtensionHook).call(extensions, module, file);
        },
        parent,
        onMain,
      );
    } catch (error) {
      if (again !== undefined) required.delete(again);
      throw error;
    } finally {
      readAhead.delete(filename);
    }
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
    const fromFile = parent?.protocol === 'file:' ? urlToPath(parent.href) : '/[module]';
    // The query and hash stay in the module's URL; the resolver takes the path.
    const url =
      isPathLike(specifier) || specifier.startsWith('file:')
        ? parseUrl(specifier, parentURL)
        : undefined;
    const suffix = url === undefined ? '' : url.search + url.hash;
    const named =
      url && /[?#%]/.test(specifier)
        ? url.href.slice(0, url.href.length - suffix.length)
        : specifier;
    const target = underConditions(context.conditions, 'import', () =>
      resolver.resolvePath(named, { fromFile, esm: true }),
    );
    if (target.kind === 'builtin') return { __proto__: null, url: target.id, format: 'builtin' };
    const path = realPath(target.path);
    return {
      __proto__: null,
      url: fileURLFromResolvedPath(path).href + suffix,
      format: importFormatByName(path, typeOf(path)),
    };
  };

  const resolveImport = (
    specifier: string,
    parentURL: string | undefined,
    attributes: ImportAttributes = NO_ATTRIBUTES,
  ): HookResolveResult =>
    hooks.resolve(
      specifier,
      { parentURL, importAttributes: attributes, conditions: defaultConditions('import') },
      importStep,
    );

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
    const imported = seams.imported(place.id);
    if (imported && place.kind === 'builtin') return place;
    const held = urls.get(place.id) ?? (imported ? filenameToUrl(place.id) : url);
    if (imported && held === url) return seams.readImported(place.id);
    const resolved = loadImport(url, place, format, importAttributes ?? attributes);
    if (held !== url && (resolved.hooked || !seams.sharedWithRequire(place.id)))
      throw new NotImplementedError(
        'module-loader.url-instance',
        `${url}: the file is loaded already as ${held}, and rifty keeps one instance of a file; restart the program (\`npm run dev\`) to load it anew`,
      );
    loaded.set(url, resolved);
    urls.set(place.id, held);
    if (resolved.kind === 'cjs') seams.staticNames(resolved);
    // Node's JSON translator: a file's value is in `require.cache` before anything runs.
    if (resolved.kind === 'json') seams.requireImported(resolved);
    return resolved;
  }

  /** A file's path and query; else the URL is the module's id and name. */
  function placeOf(url: string, { protocol }: URL): ResolvedModule {
    const empty = { source: '', packageRoot: null };
    if (protocol !== 'file:') {
      const kind = protocol === 'node:' ? 'builtin' : 'esm';
      return { ...empty, id: url, url, kind };
    }
    return { ...empty, id: urlToPath(url), url, kind: 'esm' };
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
      const read = resolver.readResolved(path, 'import');
      let { format } = context;
      if (format == null) {
        refuseImportFormat({ ...read, kind: read.kind === 'wasm' ? 'esm' : read.kind });
        const typed = typeScriptFormat(path, read.packageType) !== undefined;
        format = `${KIND_FORMAT[read.kind]}${typed ? '-typescript' : ''}`;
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
      own !== undefined && own.format === format && own.text === text ? own.module : undefined;
    // The loader's own `.ts` way (`transformSource`) takes a file as it is on disk.
    if (asRead === undefined && isTypeScriptFormat(format as string))
      throw new NotImplementedError(
        'module.registerHooks.typescript',
        `${url}: a load hook gave TypeScript text (format '${format}'); give JavaScript as 'module' or 'commonjs'`,
      );
    return {
      ...place,
      ...(asRead
        ? { packageRoot: asRead.packageRoot, packageType: asRead.packageType }
        : { compiled: true }),
      // A `.ts` is what the loader takes it for: it strips no CommonJS one.
      kind: asRead && isTypeScriptFormat(format as string) ? asRead.kind : kind,
      source: importedText(kind, text),
      hooked: kind === 'cjs' && !result.shouldBeReloadedByCJSLoader && source != null,
    };
  }

  const importedText = (kind: ModuleKind, text: string): string => {
    if (kind === 'json') return withoutBom(text);
    return kind === 'esm' ? withoutBom(text).replace(/^#![^\n]*/, '') : text;
  };

  const readText = (path: string): string => new TextDecoder().decode(readBytes(path));

  /** The `require` of a CommonJS text a hook gave to `import` (Node `loadCJSModule`): each file through `import`. */
  function importedRequire(owner: ResolvedModule) {
    return (from: string, parent?: CjsModule): CjsRequire => {
      const plain = seams.deps().makeRequire(from, parent);
      const locate = locateFrom(from);
      const parentURL = moduleUrl(owner);
      const req = ((specifier: string): unknown => {
        if (isLoaderBuiltin(specifier))
          return seams.requireImported(importHooked(specifier, parentURL));
        const path = locate(specifier);
        if (path.endsWith('.node')) return plain(specifier);
        const attributes = path.endsWith('.json') ? { type: 'json' } : NO_ATTRIBUTES;
        return seams.requireImported(importHooked(filenameToUrl(path), parentURL, attributes));
      }) as CjsRequire;
      const { paths } = plain.resolve;
      const resolve = (specifier: string): string =>
        specifier.startsWith('node:') ? specifier : resolveFilename(specifier, parent, locate);
      req.resolve = Object.assign(resolve, { paths }) as RequireResolve;
      req.main = plain.main;
      req.extensions = plain.extensions;
      req.cache = plain.cache;
      return req;
    };
  }

  function resolveFilename(
    request: string,
    parent: CjsModule | undefined,
    locate: LocateFile,
  ): string {
    const { url } = resolveCjs(request, parent, locate, false);
    return url === request && url.startsWith('node:') ? url : urlToFilename(url);
  }

  return {
    import: importHooked,
    resolveImport,
    require: requireHooked,
    resolveFilename,
    locateFrom,
    loadSource(module, filename) {
      const state = states.get(module) ?? {};
      states.set(module, state);
      if (state.format === undefined) {
        const json = registeredExtension(filename, seams.deps()) === '.json';
        state.format = json ? 'json' : requireFormatByName(filename, typeOf(filename));
      }
      const { source, format } = readState(state, filename);
      const text = source as string;
      if (format == null || isTypeScriptFormat(format)) assertNotTsCjs(filename);
      return { source: format === 'json' ? withoutBom(text) : text, format: format ?? undefined };
    },
    importedExtensions(resolved) {
      const { source, kind } = resolved;
      const run: CjsExtensionHook = (module, filename) => {
        const deps = seams.deps();
        if (!resolved.compiled) assertNotTsCjs(filename);
        if (kind === 'json') module.exports = JSON.parse(source);
        else if (kind === 'text') module.exports = source as never;
        else if (resolved.hooked) {
          const script = source.replace(/^\uFEFF?#!.*/, '');
          compileCjsSource(module, script, filename, {
            ...deps,
            makeRequire: importedRequire(resolved),
          });
        } else {
          states.set(module, { source, format: 'commonjs' });
          (deps.extensions['.js'] as CjsExtensionHook).call(deps.extensions, module, filename);
        }
      };
      return Object.assign(Object.create(null), { '.js': run });
    },
    reexport(specifier, from) {
      const key = `${from.id}\0${specifier}`;
      const known = reexports.get(key);
      if (known !== undefined) return known;
      let found: ResolvedModule | null = null;
      try {
        const parent = { path: '', filename: from.id } as CjsModule;
        const { url, format } = resolveCjs(specifier, parent, locateFrom(from.id), true);
        const filename = urlToFilename(url);
        const named = format ?? requireFormatByName(filename, typeOf(filename));
        const script = registeredExtension(filename, seams.deps()) === '.js';
        if (named === 'commonjs' || (!isLoaderBuiltin(filename) && script)) {
          const state = readState({ url, format }, filename);
          readAhead.set(filename, state);
          const kind = state.format === 'module' ? 'esm' : 'cjs';
          const source = state.source as string;
          found = { id: filename, kind, source, packageRoot: null, hooked: false };
        }
      } catch {
        // Node skips a re-export it cannot resolve or read.
      }
      reexports.set(key, found);
      return found;
    },
    required(entries) {
      for (const [request, file] of entries) required.set(request, file);
    },
    invalidate(id) {
      if (id === undefined) {
        for (const map of [required, loaded, urls, readAhead, reexports]) map.clear();
        return;
      }
      for (const [url, module] of loaded) if (module.id === id) loaded.delete(url);
      for (const [key, filename] of required) if (filename === id) required.delete(key);
      urls.delete(id);
      readAhead.delete(id);
      for (const [key, module] of reexports)
        if (module?.id === id || key.startsWith(`${id}\0`)) reexports.delete(key);
    },
  };
}
