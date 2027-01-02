import { primordials } from '@riftydev/io';
import {
  type ModuleBinding,
  type ModuleInstance,
  type NodeModule,
  createNodeModule,
} from '../builtins/module.ts';
import pathModule from '../builtins/path.ts';
import { ERR_INVALID_ARG_TYPE } from '../internal/node-validators.ts';
import { callNoting, callPlainly } from '../internal/throw-place.ts';
import { runningEsmText } from './cjs-cache.ts';
import { type CjsExtensions, type CjsLoaderDeps, type CjsRequire, compiledCjs } from './cjs.ts';
import type { EsmLoaderDeps } from './esm-job-types.ts';
import { requireEsm } from './esm-job.ts';
import type { HookedLoading } from './hooked-loading.ts';
import type { CjsModule, ModuleRegistry } from './registry.ts';
import type { ResolvedModule } from './resolved-module-read.ts';
import type { StatCache } from './stat-cache.ts';

const { ReflectApply } = primordials;

/** One loader generation's tables and entry points, as `node:module`'s defaults need them. */
export interface LoaderModuleSeams {
  readonly registry: ModuleRegistry;
  readonly stats: StatCache;
  readonly globalPaths: readonly string[];
  readonly cache: Record<string, CjsModule>;
  readonly extensions: CjsExtensions;
  detachedRequire(from: string): CjsRequire;
  loading(): HookedLoading;
  /** The loader's deps, read at call time (they are built after the Module function). */
  deps(): CjsLoaderDeps & EsmLoaderDeps;
  importMain(file: string): boolean;
  /** Node `loadESMFromCJS` of the process's main `module`: imports it, else false. */
  importCompiledMain(module: ModuleInstance, compiled: ResolvedModule): boolean;
  /** `_compile`'s text of a TypeScript `format`: its JavaScript and whether that is ES module text. */
  readTypeScript(source: string, filename: string, format: string): ResolvedModule;
  /** Whether Node would compile `text`, given without a format, as an ES module. */
  isEsmText(text: string, module: object): boolean;
  syncBuiltinESMExports(): void;
  readonly registerHooks: ModuleBinding['registerHooks'];
}

/** This generation's `require('node:module')`: Node's `Module` over the loader's own records. */
export function createLoaderModule(seams: LoaderModuleSeams): NodeModule {
  const { stats } = seams;
  const nodeModule = createNodeModule({
    cache: seams.cache,
    extensions: seams.extensions,
    createRequire: seams.detachedRequire,
    loading: seams.loading,
    stats,
    globalPaths: seams.globalPaths,
    compile: function (this: ModuleInstance, content: string, filename: string, format?: unknown) {
      if (!(this instanceof nodeModule.Module)) {
        throw new ERR_INVALID_ARG_TYPE('mod', 'Module', this);
      }
      let text = content;
      let esmText = format === 'module';
      if (
        format === 'typescript' ||
        format === 'commonjs-typescript' ||
        format === 'module-typescript'
      ) {
        const read = seams.readTypeScript(content, filename, format);
        text = read.source;
        esmText = read.kind === 'esm' && !(format === 'typescript' && nodeModule.patched);
      } else if (format !== 'module' && format !== 'commonjs')
        esmText = !nodeModule.patched && seams.isEsmText(content, this);
      if (esmText) {
        const esmSource = text.replace(/^\uFEFF?(?:#!.*)?/, '');
        const esmPlan = seams.deps().precomputedEsm?.(esmSource);
        const esm: ResolvedModule = {
          id: pathModule.resolve(filename),
          kind: 'esm',
          source: esmSource,
          packageRoot: null,
          ...(esmPlan !== undefined && { esmPlan }),
        };
        if (seams.importCompiledMain(this, esm)) return undefined;
        // `Module._cache` keeps the file's CommonJS record, the ES module takes the name in the
        // registry (Node: two caches), unless an `import` of the CommonJS one holds it.
        const held = seams.registry.get(esm.id);
        if (held?.cjsNamespace !== undefined) {
          this.exports = held.exports;
          return undefined;
        }
        if (held?.kind !== 'esm') seams.registry.invalidate(esm.id);
        runningEsmText.add(this);
        try {
          this.exports = requireEsm(esm, { ...seams.deps() });
        } finally {
          runningEsmText.delete(this);
        }
        return undefined;
      }
      let script = text.replace(/^#!.*/, '');
      if (nodeModule.patched) script = seams.loading().wrappedBody(script, filename);
      const [run, self, ...args] = compiledCjs(this as CjsModule, script, filename, seams.deps());
      stats.begin();
      const result = callPlainly() ? ReflectApply(run, self, args) : callNoting(run, self, ...args);
      stats.end();
      return result;
    },
    importMain: seams.importMain,
    syncBuiltinESMExports: seams.syncBuiltinESMExports,
    registerHooks: seams.registerHooks,
  });
  return nodeModule;
}
