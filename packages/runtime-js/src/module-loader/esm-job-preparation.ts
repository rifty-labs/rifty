import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import { CHILD_GLOBALS } from './cjs-source-rewrite.ts';
import { ModuleLoadError } from './errors.ts';
import { compileDirectEsmFactory, compileEsmFactory } from './esm-factory.ts';
import { syncTransformCeiling } from './esm-job-state.ts';
import type { EsmLoaderDeps, PreparedDependency, PreparedEsm } from './esm-job-types.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { isStartTraceEnabled, reportPreparedEsm, startTraceStats } from './prepared-cache.ts';
import type { ResolvedModule } from './resolver.ts';

export function transformedLoaderForId(id: string): 'ts' | 'tsx' | 'jsx' | null {
  if (id.endsWith('.tsx')) return 'tsx';
  if (id.endsWith('.ts')) return 'ts';
  if (id.endsWith('.jsx')) return 'jsx';
  return null;
}

export function transformedSource(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
): string | Promise<string> {
  const loader = transformedLoaderForId(resolved.id);
  if (!loader) return resolved.source;
  if (!deps.transformSource) {
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      resolved.id,
      `TS transform not configured for ${resolved.id}: the loader has no transformSource hook, so its .${loader} syntax cannot be stripped before parsing. Inject a transformSource on createModuleLoader (ADR-0052).`,
      resolved.id,
    );
  }
  return deps.transformSource({
    source: resolved.source,
    id: resolved.id,
    loader,
    workspace: deps.workspace,
  });
}

export function finishPreparation(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  source: string,
  mode: 'async' | 'sync',
): PreparedEsm {
  const tracing = isStartTraceEnabled();
  const hit = deps.childGlobal === undefined ? resolved.preparedEsmHit : undefined;
  let transformed: PreparedEsm['transformed'];
  let globalKeyCheck: string;
  let functionHelper: string;
  if (hit !== undefined) {
    if (tracing) startTraceStats().esmHits++;
    transformed = hit.prepared.transformed;
    globalKeyCheck = hit.prepared.globalKeyCheck;
    functionHelper = hit.prepared.functionHelper;
  } else {
    if (tracing) startTraceStats().esmMisses++;
    const t0 = tracing ? performance.now() : 0;
    // Call detached to keep V8's `at cachedTransformEsm` frame on syntax errors.
    const { prepareEsmTransform } = deps;
    const prepared = prepareEsmTransform(source, resolved.id);
    if (tracing) startTraceStats().esmTransformMs += performance.now() - t0;
    transformed = prepared.transformed;
    globalKeyCheck = prepared.globalKeyCheck;
    functionHelper = prepared.functionHelper;
    if (deps.childGlobal === undefined && transformedLoaderForId(resolved.id) === null) {
      reportPreparedEsm(resolved.id, resolved.packageRoot, source.length, prepared);
    }
  }
  deps.sourceMaps?.setGeneratedLineMap(resolved.id, transformed.lineMap);
  const stash: Record<string, string> = readRuntimeGlobal('esmStash') ?? {};
  stash[resolved.id] = transformed.body;
  publishRuntimeGlobal('esmStash', stash);

  const globals = deps.childGlobal ? [CHILD_GLOBALS] : [];
  const dependencies: PreparedDependency[] = [];
  for (const specifier of transformed.staticImports) {
    try {
      const dependency = deps.resolve(specifier, resolved.id, true);
      refuseImportFormat(dependency);
      dependencies.push({ specifier, resolved: dependency });
    } catch (error) {
      return { resolved, source, transformed, dependencies, unresolved: { error } };
    }
  }
  if (mode === 'sync' && transformed.hasTopLevelAwait) {
    return { resolved, source, transformed, dependencies };
  }
  if (
    mode === 'async' &&
    transformed.hasTopLevelAwait &&
    !transformed.needsGeneratorInstantiation
  ) {
    if (hit?.directFactory) {
      return { resolved, source, transformed, dependencies, directFactory: hit.directFactory };
    }
    const tCompile = tracing ? performance.now() : 0;
    const directFactory = compileDirectEsmFactory(
      resolved,
      transformed,
      globalKeyCheck,
      functionHelper,
      globals,
    );
    if (tracing) startTraceStats().esmCompileMs += performance.now() - tCompile;
    return { resolved, source, transformed, dependencies, directFactory };
  }
  if (hit?.factory) {
    return { resolved, source, transformed, dependencies, factory: hit.factory };
  }
  const tCompile = tracing ? performance.now() : 0;
  const factory = compileEsmFactory(
    resolved,
    transformed,
    transformed.hasTopLevelAwait,
    globalKeyCheck,
    functionHelper,
    globals,
  );
  if (tracing) startTraceStats().esmCompileMs += performance.now() - tCompile;
  return { resolved, source, transformed, dependencies, factory };
}

export function prepareLocalAsync(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
): PreparedEsm | Promise<PreparedEsm> {
  const source = transformedSource(resolved, deps);
  return typeof source === 'string'
    ? finishPreparation(resolved, deps, source, 'async')
    : source.then((value) => finishPreparation(resolved, deps, value, 'async'));
}

export function prepareLocalSync(resolved: ResolvedModule, deps: EsmLoaderDeps): PreparedEsm {
  if (transformedLoaderForId(resolved.id)) throw syncTransformCeiling(resolved.id);
  return finishPreparation(resolved, deps, resolved.source, 'sync');
}
