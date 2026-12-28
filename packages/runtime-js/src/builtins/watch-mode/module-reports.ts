/**
 * What a process whose environment has `WATCH_REPORT_DEPENDENCIES` tells its parent of the modules
 * it loads, message for message as Node v24.16.0 `lib/internal/modules/{cjs/loader,esm/loader,esm/resolve}.js`:
 * the parent may be a program's own `fork` and hears them as `'message'`. A thread tells its owner.
 */
import type { CjsModule } from '../../module-loader/registry.ts';
import type { ResolvedModule } from '../../module-loader/resolved-module-read.ts';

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
    loadSync(resolved: ResolvedModule, parent?: CjsModule): unknown;
    published(resolved: ResolvedModule, module: CjsModule): void;
  };
  readonly resolver: {
    resolve(specifier: string, opts: never): ResolvedModule;
    resolvePath(specifier: string, opts: { readonly fromFile: string; esm: boolean }): unknown;
  };
  extensions(): readonly string[];
  urlOf(module: ResolvedModule): string;
  dirname(path: string): string;
  /** `node_modules` of `directory` and above that exist, nearest first. */
  lookups(directory: string): readonly string[];
  isDirectory(path: string): boolean;
  /** The `package.json` of `directory`, if it has one. */
  manifest(directory: string): { readonly exports?: unknown; readonly main?: unknown } | undefined;
}

export interface ModuleReports {
  /** Node `Module._load` with a parent, before it resolves: the file this request had here, if any. */
  requested(directory: string, request: unknown): void;
  /** The process's main module, before it is compiled. */
  main(module: ResolvedModule, importedByName: boolean): void;
  /** A main found to be ES module text goes on to the ES module loader. */
  mainImported(module: ResolvedModule): void;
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
  let main: string | undefined;
  let refusable: string | undefined;

  /** What Node's `Module._findPath` tells: each place that has no such file, up to the one that has. */
  const tellTried = (request: string, directory: string, resolved: boolean) => {
    const key = `${directory}\0${request}`;
    if (!missing || found[key]) return;
    const beside = /^(?:\/|\.\.?(?:\/|$))/.test(request);
    if (beside && resolved) return;
    const tried: string[][] = [];
    const absolute = request.startsWith('/');
    for (const place of beside ? [absolute ? '' : directory] : loader.lookups(directory)) {
      const [, name = ''] = PACKAGE.exec(request) ?? [];
      const exporting = beside ? undefined : loader.manifest(`${place}/${name}`)?.exports;
      const path = join(place, request);
      if (
        (exporting ?? undefined) !== undefined ||
        isThere(DIRECTORY.test(request) ? `${path}/` : path)
      ) {
        found[key] = true;
        break;
      }
      const inside = loader.isDirectory(path);
      // Node `tryPackage` throws itself.
      if (inside && loader.manifest(path)?.main) break;
      const names = DIRECTORY.test(request) && !inside ? [] : loader.extensions();
      tried.push([path, ...names.map((extension) => path + extension)]);
    }
    // A package that asks for itself is found before any place is.
    if (resolved && !found[key]) return;
    for (const files of tried) required(...files);
  };
  const isThere = (path: string): boolean => {
    try {
      resolvePath(path, { fromFile: '/', esm: false });
      return true;
    } catch {
      return false;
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
    tellTried(request, loader.dirname(fromFile), false);
  };

  resolver.resolvePath = (specifier, opts) => {
    // Node's `require` of `#name` looks in no place.
    if (opts.esm || /^(?:#|$)/.test(specifier)) return resolvePath(specifier, opts);
    const directory = loader.dirname(opts.fromFile);
    try {
      const path = resolvePath(specifier, opts);
      if ((path as { kind: string }).kind !== 'builtin') tellTried(specifier, directory, true);
      return path;
    } catch (error) {
      if ((error as { code?: unknown }).code === 'MODULE_NOT_FOUND')
        tellTried(specifier, directory, false);
      throw error;
    }
  };
  // The module `deps.resolve` has found, whatever it then finds in its text.
  let resolving: ResolvedModule | undefined;
  resolver.resolve = (specifier, opts) => {
    resolving = resolveModule(specifier, opts);
    return resolving;
  };
  deps.resolve = (specifier, fromFile, esm, ...rest) => {
    if (!esm) return resolve(specifier, fromFile, esm, ...rest);
    resolving = undefined;
    try {
      resolving = resolve(specifier, fromFile, esm, ...rest);
    } catch (error) {
      if (resolving) imported(urlOf(resolving));
      else tellNotImported(error, specifier, fromFile);
      throw error;
    }
    if (resolving.kind === 'cjs' || resolving.kind === 'json')
      cachedByImport[resolving.id] ??= true;
    imported(urlOf(resolving));
    return resolving;
  };
  // A TypeScript file is told of before its types are stripped, which may throw.
  deps.loadSync = (module, parent) => {
    if (module.kind === 'typescript') {
      refusable = module.id;
      required(module.id);
    }
    return loadSync(module, parent);
  };
  deps.published = (resolved, module) => {
    if (asked !== undefined) known[asked] = module;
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
      if (importedByName) return imported(urlOf(module));
      main = module.id;
      required(module.id);
    },
    mainImported(module) {
      main = undefined;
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
