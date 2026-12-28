/** Runs what `node -e`, `-p` and stdin give, a script or an ES module, over one loader. */
import { closeTurn, openTurn, runTurn } from '@riftydev/io/internal';
import { joinPath } from '@riftydev/vfs/internal';
import { getProcessCwd } from '../builtins/process.ts';
import { nameEvalScript } from '../internal/error-stack-hook.ts';
import { NODE_EVAL_IMPORT } from '../internal/node-process-globals.ts';
import { importSettled, importStarted } from '../internal/pending-imports.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { callNoting } from '../internal/throw-place.ts';
import { type CjsRequire, initialiseDetachedCjsRecord, rewriteCjsSource } from './cjs.ts';
import { createDynamicImport } from './dynamic-import.ts';
import { ModuleLoadError } from './errors.ts';
import type { ModuleLoaderCore } from './loader-types.ts';
import { installNodeEvalCjsBindings } from './node-eval-cjs-bindings.ts';
import { type CjsModule, createModuleRecord } from './registry.ts';
import type { ResolvedModule } from './resolver.ts';
import { rewriteScript } from './script-rewrite.ts';

// biome-ignore lint/security/noGlobalEval: exact unwrapped Node CLI eval seam.
const indirectEvalPrimordial = globalThis.eval;
const objectDefinePropertyPrimordial = Object.defineProperty;

/** An ES module's source as `<cwd>/[eval1]`. Not the process's main: `import.meta.main` is false. */
const nodeEvalModule = (source: string, cwd: string): ResolvedModule => ({
  id: joinPath(cwd, '[eval1]'),
  // Node resolves the name against the directory's URL: its brackets stay.
  url: `${fileURLFromResolvedPath(joinPath(cwd, '-')).href.slice(0, -1)}[eval1]`,
  kind: 'esm',
  source: source.replace(/^#!.*/, ''),
  packageRoot: null,
});

type Deps = Parameters<typeof createDynamicImport>[1] &
  Parameters<typeof initialiseDetachedCjsRecord>[1];

export function createNodeEvalRuns({
  cwd,
  deps,
  makeRequire,
  trackEsmEntry,
}: {
  readonly cwd: string;
  readonly deps: Deps;
  readonly makeRequire: (from: string, parent: CjsModule) => CjsRequire;
  readonly trackEsmEntry: (resolved: ResolvedModule) => () => void;
}): Pick<ModuleLoaderCore, 'runNodeEvalScript' | 'importNodeEvalModule'> {
  return {
    runNodeEvalScript(source, name = '[eval]', imports = false) {
      const filename = joinPath(cwd, name);
      const record = createModuleRecord(name, 'cjs');
      const moduleObject = initialiseDetachedCjsRecord(record, deps, filename);
      const require = makeRequire(filename, moduleObject);
      installNodeEvalCjsBindings(moduleObject, require, name);
      let rewritten: ReturnType<typeof rewriteCjsSource> = { source, shifts: [] };
      try {
        rewritten = imports
          ? rewriteCjsSource(source, filename, NODE_EVAL_IMPORT)
          : rewriteScript(source);
      } catch (error) {
        // No script: V8 words it.
        if (!(error instanceof ModuleLoadError)) throw error;
      }
      if (rewritten.source.includes(NODE_EVAL_IMPORT))
        objectDefinePropertyPrimordial(globalThis, NODE_EVAL_IMPORT, {
          value: createDynamicImport(filename, deps),
          configurable: true,
        });
      const url = nameEvalScript(name, source, rewritten.shifts);
      const turn = openTurn();
      let returned = false;
      try {
        const result = callNoting(
          indirectEvalPrimordial,
          globalThis,
          `${rewritten.source}\n//# sourceURL=${url}`,
        );
        returned = true;
        return result;
      } finally {
        closeTurn(turn, returned);
      }
    },
    importNodeEvalModule(source) {
      importStarted();
      const resolved = nodeEvalModule(source, getProcessCwd());
      // As a file's: the preloads' ticks are ahead of the module.
      const loaded = runTurn(() => deps.loadAsyncResolved(resolved));
      const settled = trackEsmEntry(resolved);
      void loaded.then(settled, settled);
      return loaded.finally(importSettled);
    },
  };
}
