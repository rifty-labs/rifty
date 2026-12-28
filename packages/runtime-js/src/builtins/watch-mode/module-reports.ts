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
    published(resolved: ResolvedModule, module: CjsModule): void;
  };
  readonly resolver: {
    resolvePath(specifier: string, opts: { readonly fromFile: string; esm: boolean }): unknown;
  };
  extensions(): readonly string[];
  urlOf(module: ResolvedModule): string;
  dirname(path: string): string;
  /** `node_modules` of `directory` and above that exist, nearest first. */
  lookups(directory: string): readonly string[];
}

export interface ModuleReports {
  /** Node `Module._load` with a parent, before it resolves: the file this request had here, if any. */
  requested(directory: string, request: unknown): void;
  /** The process's main module, before it is compiled. */
  main(module: ResolvedModule, importedByName: boolean): void;
  /** A main found to be ES module text goes on to the ES module loader. */
  mainImported(module: ResolvedModule): void;
}

/** `missing`: a thread does not tell of files that are not there. */
export function reportModules(loader: ReportedLoader, send: Send, missing: boolean): ModuleReports {
  const { deps, resolver, urlOf } = loader;
  const { resolve, published } = deps;
  const { resolvePath } = resolver;
  const required = (file: unknown) => send({ 'watch:require': [file] });
  const imported = (module: ResolvedModule) => send({ 'watch:import': [urlOf(module)] });
  // Node `relativeResolveCache`: `directory\0request` → the record that request made.
  const known: Record<string, CjsModule | undefined> = Object.create(null);
  // Node's ES module loader has their `Module._cache` entry before any of the graph runs.
  const cachedByImport: Record<string, true> = Object.create(null);
  let asked: string | undefined;
  let main: string | undefined;

  const candidates = (base: string) => [base, ...loader.extensions().map((ext) => base + ext)];
  const tellMissing = (error: unknown, request: string, directory: string) => {
    const { code } = error as { code?: unknown };
    if (!missing || (code !== 'MODULE_NOT_FOUND' && code !== 'ERR_MODULE_NOT_FOUND')) return;
    if (request.startsWith('#') || request.startsWith('node:')) return;
    const beside = request.startsWith('.') || request.startsWith('/');
    const path = request.startsWith('/') ? request : join(directory, request);
    if (beside && code === 'ERR_MODULE_NOT_FOUND') required(path);
    for (const base of beside ? [path] : loader.lookups(directory).map((d) => `${d}/${request}`))
      send({ 'watch:require': candidates(base) });
  };

  resolver.resolvePath = (specifier, opts) => {
    try {
      return resolvePath(specifier, opts);
    } catch (error) {
      if (!opts.esm) tellMissing(error, specifier, loader.dirname(opts.fromFile));
      throw error;
    }
  };
  deps.resolve = (specifier, fromFile, esm, ...rest) => {
    let found: ResolvedModule;
    try {
      found = resolve(specifier, fromFile, esm, ...rest);
    } catch (error) {
      if (esm) tellMissing(error, specifier, loader.dirname(fromFile));
      throw error;
    }
    if (!esm) return found;
    if (found.kind === 'cjs') cachedByImport[found.id] = true;
    imported(found);
    return found;
  };
  deps.published = (resolved, module) => {
    if (asked !== undefined) known[asked] = module;
    asked = undefined;
    if (main === resolved.id) main = undefined;
    else if (!cachedByImport[resolved.id]) required(resolved.id);
    published(resolved, module);
  };

  return {
    requested(directory, request) {
      asked = `${directory}\0${String(request)}`;
      const record = known[asked];
      // Node forgets a request whose module threw.
      if (record?.state === 'errored') known[asked] = undefined;
      required(known[asked]?.filename);
    },
    main(module, importedByName) {
      if (importedByName) return imported(module);
      main = module.id;
      required(module.id);
    },
    mainImported(module) {
      main = undefined;
      imported(module);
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
