/** Which of Node's two loaders takes the process's main module (`internal/modules/run_main`), and how. */
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import type { CjsLoaderDeps } from './cjs.ts';
import { type HookedLoading, filenameToUrl } from './hooked-loading.ts';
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

/** The main's file. After `--import` one that is not there is the ES module loader's to refuse. */
export function locateMain(path: string, read: () => ResolvedModule): ResolvedModule {
  try {
    return read();
  } catch (error) {
    if (!importsEveryMain()) throw error;
    return { id: path, kind: 'unknown', source: '', packageRoot: null };
  }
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
  return resolver.resolve(filenameToUrl(main.id), { fromFile: `${cwd}/`, esm: true });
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

/** Node `Module._load(isMain)` gives its main the id '.'; `import` leaves it its path and no parent. */
export function markMain(module: CjsModule): void {
  if (importsEveryMain()) (module as { parent: unknown }).parent = undefined;
  else (module as { id: string }).id = '.';
}
