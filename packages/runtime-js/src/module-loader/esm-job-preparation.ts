import { sourceURLOf } from '../builtins/vm/callsite-projection.ts';
import {
  type Compilation,
  HOLDS_COMPILATION,
  ownScriptURL,
  setCompilation,
  setModuleFrames,
} from '../internal/error-stack-hook.ts';
import { publishRuntimeGlobal, readRuntimeGlobal } from '../internal/worker-globals.ts';
import { keepSourceMap } from '../source-maps/index.ts';
import { CHILD_GLOBALS } from './cjs-source-rewrite.ts';
import { embedderScope } from './embedder-scope.ts';
import type { TransformResult } from './esm-ast.ts';
import type { TransformHelperNames } from './esm-declaration-plan.ts';
import type {
  EsmDirectFactory,
  EsmFactory,
  EsmLoaderDeps,
  PreparedDependency,
  PreparedEsm,
} from './esm-job-types.ts';
import { refuseImportFormat } from './import-format-gap.ts';
import { moduleUrl } from './module-url.ts';
import type { ResolvedModule } from './resolver.ts';
import { esmSyntaxError, syntaxGap } from './source-error.ts';

// biome-ignore lint/security/noGlobalEval: the module's body needs native source coordinates.
const indirectEval = eval;

/**
 * Under hooks a dependency is prepared before the next one is resolved, as Node links (their call
 * order is visible); its failure ends the module's own preparation.
 */
export type OnResolved = (dependency: ResolvedModule) => { readonly error: unknown } | undefined;

export function finishPreparation(
  resolved: ResolvedModule,
  deps: EsmLoaderDeps,
  mode: 'async' | 'sync',
  onResolved?: OnResolved,
): PreparedEsm {
  const { source } = resolved;
  // Call detached to keep V8's `at cachedTransformEsm` frame on syntax errors.
  const { prepareEsmTransform } = deps;
  let prepared: ReturnType<typeof prepareEsmTransform>;
  try {
    prepared = prepareEsmTransform(source, resolved.id);
  } catch (error) {
    throw esmSyntaxError(error, source, urlOf(resolved));
  }
  const { transformed, functionHelper } = prepared;
  // Before a dependency's hooks run, as Node, which has compiled it by now.
  // Node keeps none of a URL that is no file's.
  if (resolved.url !== resolved.id) keepSourceMap(urlOf(resolved), source);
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
      directFactory: compileEsmBody(
        resolved,
        transformed,
        'async function',
        functionHelper,
        globals,
      ) as EsmDirectFactory,
    };
  }
  return {
    resolved,
    source,
    transformed,
    dependencies,
    factory: compileEsmBody(
      resolved,
      transformed,
      transformed.hasTopLevelAwait ? 'async function*' : 'function*',
      functionHelper,
      globals,
    ) as EsmFactory,
  };
}

const urlOf = (resolved: ResolvedModule): string => moduleUrl(resolved);

/** `import.meta` of a module that is no file has neither. */
const metaPath = (resolved: ResolvedModule, helper: TransformHelperNames): string =>
  resolved.url === resolved.id
    ? ''
    : `dirname: ${helper.metaDirname}, filename: ${helper.metaFilename}, `;

/**
 * The module's body, a function made by one of the loader's helpers, which the loader calls: a call
 * in this text would be a frame of the module. As `compileCjsFactory`: the head shares the source's
 * first line and the script is named by the module's URL, so V8 gives a frame Node's line and file.
 */
function compileEsmBody(
  resolved: ResolvedModule,
  { helpers: helper, body, columnShifts, instantiationBody, asyncContext }: TransformResult,
  kind: 'async function' | 'async function*' | 'function*',
  functionHelper: string,
  globals: readonly string[],
): unknown {
  const params = [
    helper.dynamicImport,
    helper.importStatic,
    helper.slots,
    '__resolveStatic',
    helper.importMetaUrl,
    helper.metaDirname,
    helper.metaFilename,
    helper.metaMain,
    helper.assetPath,
    helper.metaResolve,
    functionHelper,
    helper.topLevelAwait,
    ...globals,
  ];
  const [open, close] = asyncContext ?? ['', ''];
  const scope = embedderScope(body);
  // The last argument: the caller may give one more than `globals` names.
  const names = scope ? 'with(arguments[arguments.length-1])' : '';
  const meta = `const ${helper.importMeta} = { ${metaPath(resolved, helper)}main: ${helper.metaMain}, resolve: ${helper.metaResolve}, url: ${helper.importMetaUrl} };`;
  const [holds, held] = HOLDS_COMPILATION;
  const head = `${holds}(function(${params.join(',')}){const ${helper.runtimeObject} = Object; ${names}return (${kind}(){${meta} ${open}${instantiationBody}${kind === 'async function' ? '' : ' yield;'} `;
  const url = urlOf(resolved);
  const name = ownScriptURL(sourceURLOf(url));
  const compilation: Compilation = { text: resolved.source };
  setModuleFrames(name, url, resolved.source, head.length, columnShifts);
  setCompilation(name, compilation);
  try {
    const factory = indirectEval(`${head}${body}\n${close}})})${held}\n//# sourceURL=${name}`)(
      compilation,
    );
    return scope ? (...values: unknown[]) => factory(...values, scope) : factory;
  } catch (error) {
    publishRuntimeGlobal('esmLastBody', body);
    publishRuntimeGlobal('esmLastFile', resolved.id);
    // The source is a module to rifty's parser: what V8 refuses is rifty's text of it.
    throw syntaxGap(url, error as Error);
  }
}
