/**
 * What a process whose environment has `WATCH_REPORT_DEPENDENCIES` tells its parent of the modules
 * it loads, message for message as Node v24.16.0 `lib/internal/modules/{cjs/loader,esm/loader,esm/resolve}.js`:
 * the parent may be a program's own `fork` and hears them as `'message'`. A thread tells its owner.
 */
import type { CjsModule } from '../../module-loader/registry.ts';
import type { ResolvedModule } from '../../module-loader/resolved-module-read.ts';
import type { ResolveOptions, ResolvedPath } from '../../module-loader/resolver.ts';

type Send = (message: Record<string, unknown[]>) => void;
type Resolve = (
  specifier: string,
  fromFile: string,
  esm: boolean,
  importer?: ResolvedModule,
  ...rest: never[]
) => ResolvedModule;

export interface ReportedLoader {
  readonly deps: {
    resolve: Resolve;
    readonly registry: { has(id: string): boolean };
    loadSync(resolved: ResolvedModule, parent?: CjsModule): unknown;
    published(resolved: ResolvedModule, module: CjsModule): void;
  };
  readonly resolver: {
    resolve(specifier: string, opts: never): ResolvedModule;
    resolvePath(specifier: string, opts: ResolveOptions): ResolvedPath;
  };
  extensions(): readonly string[];
  urlOf(module: ResolvedModule): string;
  dirname(path: string): string;
  /** `node_modules` of `directory` and above that exist, nearest first. */
  lookups(directory: string): readonly string[];
  isDirectory(path: string): boolean;
  /** The `package.json` of `directory` has `exports`. */
  exporting(directory: string): boolean;
  /** … has `main`. */
  hasMain(directory: string): boolean;
}

interface Search {
  readonly seen: string[];
  /** No place answered, none threw. */
  ended: boolean;
  places: Iterable<string>;
}

export interface ModuleReports {
  /** Node `Module._load` with a parent, before it resolves: the file this request had here, if any. */
  requested(directory: string, request: unknown): void;
  /** The process's main module, before it is compiled. */
  main(module: ResolvedModule, importedByName: boolean): void;
  /** A main found to be ES module text goes on to the ES module loader. */
  mainImported(module: ResolvedModule): void;
  /** Under `module.registerHooks`: what `import` resolved to, before its load. */
  importing(module: ResolvedModule): void;
}

const PACKAGE = /^((?:@[^/]+\/)?[^/]+)/;
/** Node `_findPath`'s `trailingSlash`: only a directory answers. */
const DIRECTORY = /(?:^|\/)\.{0,2}$/;

/** `missing`: a thread does not tell of files that are not there. */
export function reportModules(loader: ReportedLoader, send: Send, missing: boolean): ModuleReports {
  const { deps, resolver, urlOf } = loader;
  const { resolve, loadSync, published } = deps;
  const { resolve: resolveModule, resolvePath } = resolver;
  const { URL, process, decodeURIComponent: decode } = globalThis;
  // Node's ES module loader reads the variable at each module, the CommonJS one at its first.
  const asks = () => Boolean(process.env.WATCH_REPORT_DEPENDENCIES);
  let cjsAsks: boolean | undefined;
  const required = (...files: unknown[]) => {
    cjsAsks ??= asks();
    if (cjsAsks) send({ 'watch:require': files });
  };
  const imported = (url: string) => {
    if (asks()) send({ 'watch:import': [url] });
  };
  // Node `relativeResolveCache`: `directory\0request` → the record that request made.
  const known: Record<string, CjsModule | undefined> = Object.create(null);
  // Node's ES module loader puts them in `Module._cache` itself, once: `true` until then.
  const cachedByImport: Record<string, boolean> = Object.create(null);
  // Node `_pathCache`.
  const found: Record<string, true> = Object.create(null);
  let asked: string | undefined;
  let making: string | undefined;
  let main: string | undefined;
  let refusable: string | undefined;

  /** `places` as they are searched: the resolver stops at the one that answers or throws. */
  const watchSearch = (places: Iterable<string>): Search => {
    const seen: string[] = [];
    const search: Search = { seen, ended: false, places: [] };
    search.places = (function* () {
      for (const place of places) {
        seen.push(place);
        yield place;
      }
      search.ended = true;
    })();
    return search;
  };

  /** What Node's `Module._findPath` tells: each place that has no such file, up to the one that has. */
  const tellTried = (request: string, opts: ResolveOptions, error?: unknown, given?: Search) => {
    const directory = loader.dirname(opts.fromFile);
    const key = `${given ? given.seen.join('\0') : directory}\0\0${request}`;
    if (!missing || found[key]) return;
    const absolute = request.startsWith('/');
    const beside = absolute || /^\.\.?(?:\/|$)/.test(request);
    let search = given;
    if (absolute || (beside && !given)) {
      const ended = (error as { code?: unknown } | undefined)?.code === 'MODULE_NOT_FOUND';
      search = { seen: [absolute ? '' : directory], ended, places: [] };
    }
    if (!search) {
      search = watchSearch(loader.lookups(directory));
      try {
        // No package is named `#name`: `import` of one looks in every place.
        if (request.startsWith('#')) for (const _ of search.places);
        else resolvePath(request, { ...opts, lookup: search.places });
      } catch {
        // `error` it is.
      }
    }
    const { seen, ended } = search;
    const last = ended ? undefined : seen.at(-1);
    const [, name = ''] = PACKAGE.exec(request) ?? [];
    // Node keeps no answer of a package's `exports`.
    if (!error && (beside || last === undefined || !loader.exporting(`${last}/${name}`)))
      found[key] = true;
    let names: readonly string[] = [];
    for (const place of ended ? seen : seen.slice(0, -1)) {
      if (!absolute && !request.startsWith('..') && !loader.isDirectory(place)) continue;
      const path = join(place, request);
      const inside = loader.isDirectory(path);
      // Node `tryPackage` throws itself.
      if (inside && loader.hasMain(path)) return;
      if (inside || !DIRECTORY.test(request)) names = loader.extensions();
      required(path, ...names.map((extension) => path + extension));
    }
  };

  const tellNotImported = (error: unknown, specifier: string, fromFile: string) => {
    const { code, url } = error as { code?: unknown; url?: string };
    const file = code === 'ERR_MODULE_NOT_FOUND';
    if (!asks() || !missing) return;
    // Resolved as they stand; it is their load that fails.
    if (/^(?!file:|node:)[a-z][a-z\d+.-]*:/i.test(specifier)) return imported(specifier);
    if (!file && code !== 'ERR_UNSUPPORTED_DIR_IMPORT') return;
    const pathOf = (address: string) => decode(new URL(address, `file://${fromFile}`).pathname);
    const named = /^(?:\/|\.\.?\/|file:)/.test(specifier) ? specifier : url;
    if (file && named !== undefined) send({ 'watch:require': [pathOf(named)] });
    const request = specifier.startsWith('file:') ? pathOf(specifier) : specifier;
    // Node asks its CommonJS loader what was meant.
    const opts = { fromFile, esm: false };
    if (request.startsWith('#')) return tellTried(request, opts, error);
    try {
      resolver.resolvePath(request, opts);
    } catch {
      // The `import` fails with its own error.
    }
  };

  resolver.resolvePath = (specifier, opts) => {
    // Node's `require` of `#name` looks in no place.
    if (opts.esm || opts.ownSearch || !/^[^#]/.test(specifier)) return resolvePath(specifier, opts);
    const search = opts.lookup && watchSearch(opts.lookup);
    try {
      const path = resolvePath(specifier, search ? { ...opts, lookup: search.places } : opts);
      if (path.kind !== 'builtin') tellTried(specifier, opts, undefined, search);
      return path;
    } catch (error) {
      if (typeof specifier === 'string') tellTried(specifier, opts, error, search);
      throw error;
    }
  };
  // The module `deps.resolve` has found, whatever it then finds in its text.
  let resolving: ResolvedModule | undefined;
  // `importing` has told of the module of this `import`; a hook may make another meanwhile.
  let told = false;
  resolver.resolve = (specifier, opts) => {
    resolving = resolveModule(specifier, opts);
    return resolving;
  };
  deps.resolve = (specifier, fromFile, esm, ...rest) => {
    if (!esm) return resolve(specifier, fromFile, esm, ...rest);
    resolving = undefined;
    const outer = told;
    told = false;
    try {
      resolving = resolve(specifier, fromFile, esm, ...rest);
      if (resolving.kind === 'cjs' || resolving.kind === 'json')
        cachedByImport[resolving.id] ??= !deps.registry.has(resolving.id);
      if (!told) imported(urlOf(resolving));
      return resolving;
    } catch (error) {
      if (told) throw error;
      if (resolving) imported(urlOf(resolving));
      else tellNotImported(error, specifier, fromFile);
      throw error;
    } finally {
      told = outer;
    }
  };
  // A TypeScript file is told of before its types are stripped, which may throw.
  deps.loadSync = (module, parent) => {
    if (module.kind === 'typescript') {
      refusable = module.id;
      required(module.id);
    }
    making = asked;
    asked = undefined;
    try {
      return loadSync(module, parent);
    } finally {
      making = undefined;
    }
  };
  deps.published = (resolved, module) => {
    // Under `module.registerHooks` a request does not pass `loadSync`.
    const request = making ?? (cachedByImport[resolved.id] ? undefined : asked);
    if (request !== undefined) known[request] = module;
    making = undefined;
    asked = undefined;
    if (main === resolved.id) main = undefined;
    else if (refusable === resolved.id) refusable = undefined;
    else if (cachedByImport[resolved.id]) cachedByImport[resolved.id] = false;
    else required(resolved.id);
    published(resolved, module);
  };

  return {
    requested(directory, request) {
      // Node's `require` refuses it first.
      if (typeof request !== 'string' || request === '') return;
      asked = `${directory}\0${request}`;
      const record = known[asked];
      // Node forgets a request whose module threw.
      if (record?.state === 'errored') known[asked] = undefined;
      required(known[asked]?.filename);
    },
    main(module, importedByName) {
      if (told) return;
      if (importedByName) return imported(urlOf(module));
      main = module.id;
      required(module.id);
    },
    mainImported(module) {
      main = undefined;
      if (!told) imported(urlOf(module));
    },
    importing(module) {
      told = true;
      imported(urlOf(module));
    },
  };
}

function join(directory: string, request: string): string {
  const parts: string[] = [];
  for (const part of `${directory}/${request}`.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '' && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}
