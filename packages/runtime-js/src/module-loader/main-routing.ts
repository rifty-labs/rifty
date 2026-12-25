/** Which of Node's two loaders takes the process's main module (`internal/modules/run_main`), and how. */
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import type { CjsLoaderDeps } from './cjs.ts';
import { type HookedLoading, filenameToUrl } from './hooked-loading.ts';
import { ERR_MODULE_NOT_FOUND } from './not-found-errors.ts';
import type { CjsModule } from './registry.ts';
import { type ResolvedModule, safeEndsWith } from './resolved-module-read.ts';
import type { Resolver } from './resolver.ts';
import { mainTypeScript } from './typescript-routes.ts';
import type { TypeScriptSources } from './typescript-source.ts';

/** After `--import`, Node hands its ES module loader every main: a module as any other to it. */
export const importsEveryMain = (): boolean => nodeStartupOptions().imports.length > 0;

/** Else by name and package type alone: the ES module loader refuses an extension it does not know. */
export function isEsmMain({ id, kind, packageType }: ResolvedModule): boolean {
  if (importsEveryMain() || kind === 'wasm') return true;
  return packageType === 'module'
    ? !safeEndsWith(id, '.cjs') && !safeEndsWith(id, '.cts')
    : safeEndsWith(id, '.mjs') || safeEndsWith(id, '.mts');
}

/** A main by its path alone: after `--import` one that is not there is the ES module loader's to refuse. */
export const mainAt = (path: string): ResolvedModule => ({
  id: path,
  kind: 'unknown',
  source: '',
  packageRoot: null,
});

/** `Module.runMain(file)`: the main if the ES module loader takes it, else `Module._load` does. */
export function esmMainOf(file: string, resolver: Resolver): ResolvedModule | undefined {
  let main: ResolvedModule;
  try {
    main = resolver.resolve(file, { fromFile: file, esm: false, main: true });
  } catch {
    return importsEveryMain() ? mainAt(file) : undefined; // `_load` reports it.
  }
  return isEsmMain(main) ? main : undefined;
}

/** A main the ES module loader takes: under hooks and after `--import`, Node imports its URL. */
export function mainByUrl(
  main: ResolvedModule,
  cwd: string,
  resolver: Resolver,
  hooked: HookedLoading | false,
): ResolvedModule {
  if (hooked) return hooked.import(filenameToUrl(main.id), undefined);
  if (!importsEveryMain()) return main;
  const found = resolver.resolve(filenameToUrl(main.id), { fromFile: `${cwd}/`, esm: true });
  // An `import` here would take `main.mjs` for `main` (compat/process.md); the main was looked for already.
  if (found.id !== main.id) throw new ERR_MODULE_NOT_FOUND(main.id, `${cwd}/`, true);
  return found;
}

/** A main whose hook gave ES module text, as Node's `import` then reads the file: no format for `.tsx`, `.jsx`. */
export function importedMain(main: ResolvedModule): ResolvedModule {
  const unknown = safeEndsWith(main.id, '.tsx') || safeEndsWith(main.id, '.jsx');
  return unknown ? { ...main, kind: 'unknown' } : main;
}

export const readMain = (
  main: ResolvedModule,
  sources: TypeScriptSources,
  deps: CjsLoaderDeps,
): ResolvedModule =>
  importsEveryMain() ? sources.read(main, 'import') : mainTypeScript(main, sources, deps);

/** The CommonJS record being made is the main's. `imported`: by the ES module loader, after `--import`. */
export interface MainClaim {
  readonly id: string;
  readonly imported?: boolean;
  onMain(module: CjsModule): void;
}

/** Node `Module._load(isMain)` gives its main the id '.'; `import` leaves it its path and no parent. */
export function markMain(module: CjsModule, { imported }: MainClaim): void {
  if (imported) (module as { parent: unknown }).parent = undefined;
  else (module as { id: string }).id = '.';
}

/** This file is the main as `require` loads one: `require.extensions` has it. */
export const requiredMain = (claim: MainClaim | undefined, id: string): boolean =>
  claim?.id === id && !claim.imported;
