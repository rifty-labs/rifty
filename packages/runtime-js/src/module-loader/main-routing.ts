/** Which of Node's two loaders takes the process's main module (`internal/modules/run_main`), and how. */
import type { FsSync } from '@riftydev/vfs';
import { groupHooks } from '../internal/group-hooks.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import type { HookedLoading } from './hooked-loading.ts';
import { filenameToUrl, mainImporter } from './module-url.ts';
import type { CjsModule } from './registry.ts';
import {
  type ResolvedModule,
  isTextFile,
  isTypeScriptFile,
  safeEndsWith,
} from './resolved-module-read.ts';
import type { Resolver } from './resolver.ts';
import type { TypeScriptSources } from './typescript-source.ts';

let byRunner = false;
/** Whether a main that starts now is `node:test`'s first file: no entry of the program, no `Module.runMain`. */
export const startedByRunner = (): boolean => byRunner;
/** The start is decided, its code runs next: what that starts is no runner's. */
export function runnerStarts(): boolean {
  const started = byRunner;
  byRunner = false;
  return started;
}
/** `run` starts a main for `node:test`, which imports its first file with no parent (`--test-isolation=none`). */
export function asRunner<T>(run: () => T): T {
  byRunner = true;
  try {
    return run();
  } finally {
    byRunner = false;
  }
}

/** After `--import`, and from `node:test`, Node's ES module loader has every main: a module as any other to it. */
export const importsEveryMain = (): boolean => byRunner || nodeStartupOptions().imports.length > 0;

/** Else by name and package type alone: the ES module loader refuses an extension it does not know. */
export function isEsmMain({ id, kind, packageType }: ResolvedModule): boolean {
  if (importsEveryMain() || kind === 'wasm') return true;
  const typeScript = isTypeScriptFile(id);
  return packageType === 'module'
    ? !safeEndsWith(id, '.cjs') && !(typeScript && safeEndsWith(id, '.cts'))
    : safeEndsWith(id, '.mjs') || (typeScript && safeEndsWith(id, '.mts'));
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
  } catch (error) {
    if (importsEveryMain()) return mainAt(file);
    // Node reads the package's `type` here; any other failure is `_load`'s to report.
    if ((error as { code?: unknown }).code === 'ERR_INVALID_PACKAGE_CONFIG') throw error;
    return undefined;
  }
  if (!importsEveryMain()) resolver.typeScope(main.id, 'main');
  return isEsmMain(main) ? main : undefined;
}

/** A main the ES module loader takes: under hooks and after `--import`, Node imports its URL. */
export function mainByUrl(
  main: ResolvedModule,
  resolver: Resolver,
  hooked: HookedLoading | false,
): ResolvedModule {
  if (hooked) return hooked.import(filenameToUrl(main.id), undefined);
  if (!importsEveryMain()) return importedMain(main);
  const at = { fromFile: mainImporter(), esm: true, exact: true };
  return importedMain(resolver.resolve(filenameToUrl(main.id), at));
}

/** A main as Node's `import` reads the file: no format for `.tsx`, `.jsx`, a text file. */
export function importedMain(main: ResolvedModule): ResolvedModule {
  const unknown =
    safeEndsWith(main.id, '.tsx') || safeEndsWith(main.id, '.jsx') || isTextFile(main.id);
  return unknown ? { ...main, kind: 'unknown' } : main;
}

export const readMain = (main: ResolvedModule, sources: TypeScriptSources): ResolvedModule =>
  sources.read(main, importsEveryMain() || main.kind === 'esm' ? 'import' : 'require');

/** A file `import` would make an ES module of, by what it holds. */
export const readsAsEsm = (file: string, vfs: FsSync, resolver: Resolver): boolean =>
  file[0] === '/' &&
  vfs.statSyncOrNull(file)?.isFile === true &&
  /^(?:esm|typescript)$/.test(resolver.readResolved(file).kind);

/** The CommonJS record being made is the main's. `imported`: by the ES module loader, after `--import`. */
export interface MainClaim {
  readonly id: string;
  readonly imported?: boolean;
  onMain(module: CjsModule): void;
  /** Its throw, at once: before the ticks and promise jobs it queued. */
  readonly onThrow?: ((error: unknown) => void) | undefined;
}

/**
 * A main `Module._load` runs. Its throw, one of a replaced `_load` too, is told at once and rejects;
 * after `--import`, where Node runs it in a promise, it is told in the rejection's first job.
 */
export function tellingThrow<T>(
  run: (onThrow: MainClaim['onThrow']) => T,
  onThrow: MainClaim['onThrow'],
): Promise<T> {
  const told = importsEveryMain() ? undefined : onThrow;
  const loaded = new Promise<T>((done) => {
    try {
      done(run(told));
    } catch (error) {
      told?.(error);
      throw error;
    }
  });
  if (onThrow && !told) tellTestProgram(loaded, onThrow);
  return loaded;
}

/**
 * A program that has asked for `node:test` is told its main's rejection in the first job after it: the
 * runner, still starting, ends with it, as Node's. Any other hears it from `runNodeEntry`, some jobs later
 * (backlog `main-error-turn`).
 */
export function tellTestProgram(loaded: Promise<unknown>, onThrow: (error: unknown) => void): void {
  void loaded.catch((error) => {
    if (groupHooks.nodeTest?.asked()) onThrow(error);
  });
}

/** Node `Module._load(isMain)` gives its main the id '.'; `import` leaves it its path and no parent. */
export function markMain(module: CjsModule, { imported }: MainClaim): void {
  if (imported) (module as { parent: unknown }).parent = undefined;
  else (module as { id: string }).id = '.';
}

/** This file is the main as `require` loads one: `require.extensions` has it. */
export const requiredMain = (claim: MainClaim | undefined, id: string): boolean =>
  claim?.id === id && !claim.imported;
