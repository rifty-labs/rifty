/** Which of Node's two loaders takes the process's main module (`internal/modules/run_main`). */
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { type HookedLoading, filenameToUrl } from './hooked-loading.ts';
import type { ResolvedModule, Resolver } from './resolver.ts';

/** After `--import`, Node hands its ES module loader every main. */
export const importsEveryMain = (): boolean => nodeStartupOptions().imports.length > 0;

/** Node `shouldUseESMLoader`: else by the file's name and package type alone. */
export const importsMain = ({
  id,
  kind,
  packageType,
}: Pick<ResolvedModule, 'id' | 'kind' | 'packageType'>): boolean =>
  importsEveryMain() ||
  kind === 'wasm' ||
  (packageType === 'module'
    ? !id.endsWith('.cjs') && !id.endsWith('.cts')
    : id.endsWith('.mjs') || id.endsWith('.mts'));

/** The main's file. One that is not there is the ES module loader's to refuse, after `--import`. */
export function locateMain(path: string, read: () => ResolvedModule): ResolvedModule {
  try {
    return read();
  } catch (error) {
    if (!importsEveryMain()) throw error;
    return { id: path, kind: 'unknown', source: '', packageRoot: null };
  }
}

/** A main the ES module loader takes: Node imports its URL. */
export const readImportedMain = (
  path: string,
  cwd: string,
  resolver: Resolver,
  hooked: false | Pick<HookedLoading, 'import'>,
): ResolvedModule =>
  hooked
    ? hooked.import(filenameToUrl(path), undefined)
    : resolver.resolve(filenameToUrl(path), { fromFile: `${cwd}/`, esm: true });

/** Node `Module._load(isMain)`: a main the CommonJS loader took itself. */
export function markDirectMain(module: { id: string; parent: unknown }): void {
  module.id = '.';
  module.parent = null;
}
