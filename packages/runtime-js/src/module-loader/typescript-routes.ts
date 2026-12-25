/**
 * Where the loader takes a `.ts` another way than a `.js`, as Node v24.16.0 (ADR-0680): a hook of the
 * suffix gets the file as written, `import` strips it itself and asks no hook.
 */
import {
  type CjsExtensionHook,
  type CjsLoaderDeps,
  compileCjsSource,
  hasGuestHook,
} from './cjs.ts';
import { type ResolvedModule, isTypeScriptFile } from './resolved-module-read.ts';
import type { TypeScriptSources } from './typescript-source.ts';

/** `require` of a `.ts` without a package type; `loadedEsm`: the default handler has its ES module. */
export function requiredTypeScript(
  found: ResolvedModule,
  sources: TypeScriptSources,
  deps: CjsLoaderDeps,
  loadedEsm: boolean,
): ResolvedModule {
  // Its text may be an ES module to `import`, which strips it itself.
  return !loadedEsm && hasGuestHook(found.id, deps)
    ? { ...found, kind: 'cjs', besideImport: true }
    : { ...found, kind: sources.read(found, 'require').kind };
}

/** The process's main: a hook gets a CommonJS one as written. */
export function mainTypeScript(
  main: ResolvedModule,
  sources: TypeScriptSources,
  deps: CjsLoaderDeps,
): ResolvedModule {
  return main.typescript && main.kind !== 'esm' && hasGuestHook(main.id, deps)
    ? { ...main, kind: 'cjs' as const, typescript: false }
    : sources.read(main, main.kind === 'esm' ? 'import' : 'require');
}

/** The text `_compile` got under one of Node's TypeScript formats. */
export function compiledTypeScript(
  source: string,
  id: string,
  format: string,
  sources: TypeScriptSources,
): ResolvedModule {
  const kind = format === 'module-typescript' ? 'esm' : 'cjs';
  return sources.read(
    {
      id,
      source,
      kind: format === 'typescript' ? format : kind,
      typescript: true,
      packageRoot: null,
    },
    'require',
  );
}

/**
 * Node compiles a `.ts` that `import` read itself, past `require.extensions` and `_compile`; the
 * process's CommonJS main goes through them.
 */
export function importedTypeScriptDeps<Deps extends CjsLoaderDeps>(
  { id, source }: ResolvedModule,
  deps: Deps,
  isMain: boolean,
): Deps {
  if (!isTypeScriptFile(id) || isMain) return { ...deps };
  const compile: CjsExtensionHook = (module, filename) => {
    compileCjsSource(module, source, filename, deps);
  };
  return { ...deps, extensions: Object.assign(Object.create(null), { '.js': compile }) };
}
