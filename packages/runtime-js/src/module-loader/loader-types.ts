import type { EsmTransformStore } from './esm-transform-store.ts';
import type { ImportAttributes } from './module-hooks.ts';
import type { NamespaceBox } from './namespace-box.ts';
import type { NodeEvalCompiler, NodeEvalName } from './node-eval-error.ts';
import type { ModuleRegistry } from './registry.ts';
import type { ModuleAnalysisLookup } from './resolved-module-read.ts';
import type { PathAliases, ResolvedModule, Resolver } from './resolver.ts';
import type { TwinSubstitution } from './twin-substitution.ts';

export type LoadImport = (
  specifier: string,
  fromFile: string,
  importer?: ResolvedModule | 'cjs',
  attributes?: ImportAttributes,
) => Promise<NamespaceBox>;

export interface ModuleLoaderOptions {
  /** Working directory used when the caller passes a relative `entry` to `import`/`require`. */
  readonly cwd?: string;
  /**
   * tsconfig-style path aliases (ADR-0066), e.g. `{ "@/*": "/workspace/src/*" }`.
   * Targets are absolute VFS path patterns; the host owns config discovery.
   * Absent = Node-faithful resolution (bare `@/foo` is `MODULE_NOT_FOUND`).
   */
  readonly paths?: PathAliases;
  /** Nearest tsconfig discovery; requires await preloadTsconfigPaths() first (ADR-0382). */
  readonly autoDiscoverTsconfigPaths?: boolean;
  /** Optional load-time native-package → twin redirect hook. */
  readonly twinSubstitution?: TwinSubstitution;
  /** Plans other realms made of the same source (`esm-transform-store.ts`, ADR-0631). */
  readonly esmTransformStore?: EsmTransformStore;
  /** Analyses of files computed ahead, by the bytes a read returns (an isolate's template, ADR-0572). */
  readonly precomputedAnalysis?: ModuleAnalysisLookup;
}

export interface ModuleLoader {
  /** Synchronous Node require, including fully synchronous plain-JS ESM graphs. */
  require(specifier: string, from?: string): unknown;
  /** Asynchronous import — works for both CJS and ESM. */
  import(specifier: string, from?: string): Promise<Record<string, unknown>>;
  /** Direct id-based loader (used by REPL and tests). */
  loadById(id: string, esm?: boolean): Promise<Record<string, unknown>>;
  /**
   * The coherent invalidation seam. Drops the module record, CJS import job,
   * id-keyed transform/AST caches, and resolver caches in lockstep, so a reload
   * re-resolves + re-transforms cleanly. No `id` wipes everything (the
   * `load-fixture` hot path uses this so loader + resolver survive editor saves);
   * an absolute `id` removes only that entry — the hook for HMR / per-file
   * updates. See {@link ModuleRegistry.invalidate} for the
   * single-entry-vs-dependency-graph contract (HMR callers MUST call THIS, not
   * `registry.invalidate`).
   */
  invalidate(id?: string): void;
  /**
   * WARNING: do NOT call `registry.invalidate(id)` for HMR — it drops only the
   * execution record, leaving import-job/transform/AST/resolver caches stale.
   * Use {@link ModuleLoader.invalidate} instead. Exposed for read access (e.g.
   * tests inspecting cached records).
   */
  readonly registry: ModuleRegistry;
  readonly resolver: Resolver;
}

export interface NodeEvalScriptRunner {
  readonly registry: ModuleRegistry;
  /** Its cache is the program's: `--require` preloads go through it. */
  readonly loader: ModuleLoader;
  run(source: string, compiler?: NodeEvalCompiler): unknown;
  /** The source as Node's `--input-type=module` (or ES module syntax) entry, `<cwd>/[eval1]`. */
  importModule(source: string): Promise<unknown>;
}

export interface ModuleLoaderCore {
  readonly loader: ModuleLoader;
  runNodeEvalScript(
    source: string,
    explicitCommonJs: boolean,
    compiler?: NodeEvalCompiler,
    name?: NodeEvalName,
    imports?: boolean,
  ): unknown;
  importNodeEvalModule(source: string): Promise<NamespaceBox>;
}
