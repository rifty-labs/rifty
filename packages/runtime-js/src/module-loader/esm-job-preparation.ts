import { setColumnShifts } from '../internal/error-stack-hook.ts';
import { HostFunction } from '../internal/host-function.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import { CHILD_GLOBALS } from './cjs-source-rewrite.ts';
import { ModuleLoadError } from './errors.ts';
import type { TransformHelperNames } from './esm-declaration-plan.ts';
import { syncTransformCeiling } from './esm-job-state.ts';
import type {
  EsmDirectFactory,
  EsmFactory,
  EsmLoaderDeps,
  PreparedDependency,
  PreparedEsm,
} from './esm-job-types.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import type { ResolvedModule } from './resolver.ts';

export function transformedLoaderOf({ id, compiled }: ResolvedModule): 'ts' | 'tsx' | 'jsx' | null {
  if (compiled) return null;
  if (id.endsWith('.tsx')) return 'tsx';
  if (id.endsWith('.ts')) return 'ts';
  if (id.endsWith('.jsx')) return 'jsx';
  return null;
}

export function transformedSource(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
): string | Promise<string> {
  const loader = transformedLoaderOf(resolved);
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

/**
 * Under hooks a dependency is prepared before the next one is resolved, as Node links (their call
 * order is visible); its failure ends the module's own preparation.
 */
export type OnResolved = (dependency: ResolvedModule) => { readonly error: unknown } | undefined;

export function finishPreparation(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  source: string,
  mode: 'async' | 'sync',
  onResolved?: OnResolved,
): PreparedEsm {
  // Call detached to keep V8's `at cachedTransformEsm` frame on syntax errors.
  const { prepareEsmTransform } = deps;
  const { transformed, functionHelper } = prepareEsmTransform(source, resolved.id);
  deps.sourceMaps?.setGeneratedLineMap(resolved.id, transformed.lineMap);
  const stash: Record<string, string> = readRuntimeGlobal('esmStash') ?? {};
  stash[resolved.id] = transformed.body;
  publishRuntimeGlobal('esmStash', stash);

  const globals = deps.childGlobal ? [CHILD_GLOBALS] : [];
  const dependencies: PreparedDependency[] = [];
  const attributes = onResolved && deps.hooks?.staticAttributes(source);
  for (const specifier of transformed.staticImports) {
    let dependency: ResolvedModule;
    try {
      dependency = deps.resolve(specifier, resolved.id, true, resolved, attributes?.get(specifier));
      refuseImportFormat(dependency);
      dependencies.push({ specifier, resolved: dependency });
    } catch (error) {
      return { resolved, source, transformed, dependencies, unresolved: { error } };
    }
    const unresolved = onResolved?.(dependency);
    if (unresolved) return { resolved, source, transformed, dependencies, unresolved };
  }
  if (mode === 'sync' && transformed.hasTopLevelAwait) {
    return { resolved, source, transformed, dependencies };
  }
  if (
    mode === 'async' &&
    transformed.hasTopLevelAwait &&
    !transformed.needsGeneratorInstantiation
  ) {
    return {
      resolved,
      source,
      transformed,
      dependencies,
      directFactory: compileDirectEsmFactory(resolved, transformed, functionHelper, globals),
    };
  }
  return {
    resolved,
    source,
    transformed,
    dependencies,
    factory: compileEsmFactory(
      resolved,
      transformed,
      transformed.hasTopLevelAwait,
      functionHelper,
      globals,
    ),
  };
}

export function prepareLocalAsync(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  onResolved?: OnResolved,
): PreparedEsm | Promise<PreparedEsm> {
  const source = transformedSource(resolved, deps);
  return typeof source === 'string'
    ? finishPreparation(resolved, deps, source, 'async', onResolved)
    : source.then((value) => finishPreparation(resolved, deps, value, 'async', onResolved));
}

export function prepareLocalSync(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  onResolved?: OnResolved,
): PreparedEsm {
  if (transformedLoaderOf(resolved)) throw syncTransformCeiling(resolved.id);
  return finishPreparation(resolved, deps, resolved.source, 'sync', onResolved);
}

/** `import.meta` of a module that is no file has neither. */
const metaPath = (resolved: ResolvedModule, helper: TransformHelperNames): string =>
  resolved.url === resolved.id
    ? ''
    : `dirname: ${helper.metaDirname}, filename: ${helper.metaFilename}, `;

function compileEsmFactory(
  resolved: ResolvedModule,
  transformed: PreparedEsm['transformed'],
  asyncBody: boolean,
  functionHelper: string,
  globals: string[],
): EsmFactory {
  const helper = transformed.helpers;
  const [open, close] = transformed.asyncContext ?? ['', ''];
  const head = `const ${helper.runtimeObject} = Object; return (${asyncBody ? 'async ' : ''}function* () {\nconst ${helper.importMeta} = { ${metaPath(resolved, helper)}main: ${helper.metaMain}, resolve: ${helper.metaResolve}, url: ${helper.importMetaUrl} }; ${open}${transformed.instantiationBody} yield;\n`;
  setBodyShifts(resolved.id, head, transformed.columnShifts);
  try {
    return new HostFunction(
      helper.dynamicImport,
      helper.importStatic,
      helper.slots,
      '__resolveStatic',
      helper.rebuildExports,
      helper.importMetaUrl,
      helper.metaDirname,
      helper.metaFilename,
      helper.metaMain,
      helper.assetPath,
      helper.metaResolve,
      functionHelper,
      helper.topLevelAwait,
      ...globals,
      `${head}${transformed.body}\n${close}})();\n//# sourceURL=${resolved.id}`,
    ) as EsmFactory;
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    publishRuntimeGlobal('esmLastBody', transformed.body);
    publishRuntimeGlobal('esmLastFile', resolved.id);
    const stack = (error as Error).stack ?? '';
    const match = /<anonymous>:(\d+):(\d+)/.exec(stack);
    const around = match
      ? snippetForBody(transformed.body, Number(match[1]), Number(match[2]))
      : `\n(no offset in stack; body length=${transformed.body.length}, stashed at globalThis.__rifty.esmLastBody)`;
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      resolved.id,
      `Failed to wrap transformed ESM body for ${resolved.id}: ${message}${around}`,
      resolved.id,
    );
  }
}

function compileDirectEsmFactory(
  resolved: ResolvedModule,
  transformed: PreparedEsm['transformed'],
  functionHelper: string,
  globals: string[],
): EsmDirectFactory {
  const helper = transformed.helpers;
  const [open, close] = transformed.asyncContext ?? ['', ''];
  const head = `const ${helper.runtimeObject} = Object; return (async function () {
const ${helper.importMeta} = { ${metaPath(resolved, helper)}main: ${helper.metaMain}, resolve: ${helper.metaResolve}, url: ${helper.importMetaUrl} }; ${open}${transformed.instantiationBody}
`;
  setBodyShifts(resolved.id, head, transformed.columnShifts);
  try {
    return new HostFunction(
      helper.dynamicImport,
      helper.importStatic,
      helper.slots,
      '__resolveStatic',
      helper.rebuildExports,
      helper.importMetaUrl,
      helper.metaDirname,
      helper.metaFilename,
      helper.metaMain,
      helper.assetPath,
      helper.metaResolve,
      functionHelper,
      helper.topLevelAwait,
      ...globals,
      `${head}${transformed.body}
${close}})();
//# sourceURL=${resolved.id}`,
    ) as EsmDirectFactory;
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      resolved.id,
      `Failed to wrap transformed ESM body for ${resolved.id}: ${message}`,
      resolved.id,
    );
  }
}

/** The constructor puts two lines before its text; `head` ends the line before the body. */
function setBodyShifts(url: string, head: string, shifts: readonly number[]): void {
  const before = head.split('\n').length + 1;
  setColumnShifts(
    url,
    shifts.map((value, i) => (i % 3 === 0 ? value + before : value)),
  );
}

function snippetForBody(body: string, line: number, _col: number): string {
  const bodyLine = line - 2;
  const lines = body.split('\n');
  const start = Math.max(0, bodyLine - 4);
  const end = Math.min(lines.length, bodyLine + 4);
  const numbered = lines
    .slice(start, end)
    .map((text, index) => {
      const lineNumber = start + index;
      const marker = lineNumber === bodyLine - 1 ? '>> ' : '   ';
      const display = text.length > 200 ? `${text.slice(0, 200)}…` : text;
      return `${marker}${String(lineNumber + 1).padStart(5, ' ')} | ${display}`;
    })
    .join('\n');
  return `\nNear body line ${bodyLine}:\n${numbered}`;
}
