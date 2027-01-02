/**
 * AST-based ESM → async-function-body transformer.
 *
 * Replaces the earlier regex + zone-scanner approach (ADR 0009). acorn parses
 * the source; `esm-declaration-plan.ts` rewrites import/export declarations,
 * `esm-import-references.ts` the references to imported names.
 *
 * The result body, run as the body of an `async () => { ... }`, uses generated
 * helper names chosen per source so user bindings cannot shadow loader plumbing.
 */

import type { Program } from 'acorn';
import {
  collectAsyncContextWraps,
  installMark,
  parseNotingAsync,
} from './async-context-rewrite.ts';
import { type SourceHelperNames, createSourceHelperNames } from './cjs-source-rewrite.ts';
import { coverage } from './coverage-edits.ts';
import { ModuleLoadError } from './errors.ts';
import {
  type LinkedExports,
  type TransformHelperNames,
  planEsmDeclarations,
} from './esm-declaration-plan.ts';
import { type EsmEdit, applyEdits } from './esm-edits.ts';
import { collectImportReferenceRewrites } from './esm-import-references.ts';
import { topLevelAwaitEdits, topLevelAwaitSites } from './esm-tla-sites.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';

export type {
  LinkedExports,
  LinkedImportBinding,
  LinkedLocalExport,
  LinkedNamedReexport,
  LinkedNamespaceReexport,
  TransformHelperNames,
} from './esm-declaration-plan.ts';

/**
 * Mangled binding the generated body uses to reach the REAL global `Object`
 * (for `Object.defineProperty`/`Object.keys` in export/re-export codegen). A
 * module may legally `export const Object = …` (opencode's `config/permission.ts`
 * does), shadowing the global and breaking bare `Object.*` in generated code.
 * `esm.ts` binds this name to the real `Object` at FUNCTION scope — outside the
 * user-body arrow, where the module's `const Object` can't reach it. Kept in
 * sync with `esm-job-preparation.ts`, the only consumer.
 */
export const RUNTIME_OBJECT_BINDING = '__riftyObject';

export interface TransformResult {
  /** The rewritten body (no `async () =>` wrapper — caller adds that). */
  readonly body: string;
  /** `AppliedEdits.columnShifts` over the body's lines. */
  readonly columnShifts: readonly number[];
  /** Every static import / re-export specifier — preloaded by the caller. */
  readonly staticImports: readonly string[];
  /** True when module evaluation itself can suspend (nested functions excluded). */
  readonly hasTopLevelAwait: boolean;
  /** Goes around the whole body, instantiation included, when module evaluation suspends. */
  readonly asyncContext: readonly [open: string, close: string] | undefined;
  /** Static export graph descriptors consumed by the loader's link phase. */
  readonly linkedExports: LinkedExports;
  /** Generator pre-yield declarations: exposes bindings after declaration instantiation. */
  readonly instantiationBody: string;
  /** Exported function/var bindings require the shared generator environment before deps run. */
  readonly needsGeneratorInstantiation: boolean;
  /** Collision-free helper identifiers used by the rewritten body. */
  readonly helpers: TransformHelperNames;
}

function createHelperNames(names: SourceHelperNames): TransformHelperNames {
  return {
    dynamicImport: names.unique('__import'),
    importStatic: names.unique('__importStatic'),
    slots: names.unique('__slots'),
    importMeta: names.unique('import_meta'),
    importMetaUrl: names.unique('__importMetaUrl'),
    metaDirname: names.unique('__metaDirname'),
    metaFilename: names.unique('__metaFilename'),
    metaMain: names.unique('__metaMain'),
    assetPath: names.unique('__assetPath'),
    metaResolve: names.unique('__metaResolve'),
    runtimeObject: names.unique(RUNTIME_OBJECT_BINDING),
    topLevelAwait: names.unique('__tla'),
  };
}

type TransformEsmOnParsed = (
  program: Program,
  helperNames: SourceHelperNames,
  helpers: TransformHelperNames,
) => readonly EsmEdit[];

/**
 * What `transformEsm` decides about a source: everything but the rendered body. Plain data (a
 * transform store carries it between Workers, `esm-plan-record.ts`); `renderEsmTransform` over the
 * same source makes the same body.
 */
export interface EsmTransformPlan {
  /** `applyEdits` producers, outermost rank first: declarations, context, `onParsed`, references, TLA sites. */
  readonly producers: readonly (readonly EsmEdit[])[];
  readonly staticImports: readonly string[];
  readonly hasTopLevelAwait: boolean;
  readonly asyncContext: TransformResult['asyncContext'];
  readonly linkedExports: LinkedExports;
  readonly instantiationBody: string;
  readonly needsGeneratorInstantiation: boolean;
  readonly helpers: TransformHelperNames;
}

/** The plan's body over `source` (the source it was planned from). */
export function renderEsmTransform(
  source: string,
  plan: EsmTransformPlan,
  id: string,
): TransformResult {
  const counters = coverage.edits?.(source, id, true);
  const applied = applyEdits(
    source,
    counters ? [counters[0], ...plan.producers, counters[1]] : plan.producers,
    false,
  );
  installMark(source, plan.producers[1]);
  installMark(source, plan.producers[2]);
  if (plan.asyncContext)
    installMark(source, [{ start: 0, end: 0, open: plan.asyncContext[0], close: '' }]);
  return {
    body: applied.body,
    columnShifts: applied.columnShifts,
    staticImports: plan.staticImports,
    hasTopLevelAwait: plan.hasTopLevelAwait,
    asyncContext: plan.asyncContext,
    linkedExports: plan.linkedExports,
    instantiationBody: plan.instantiationBody,
    needsGeneratorInstantiation: plan.needsGeneratorInstantiation,
    helpers: plan.helpers,
  };
}

const ESM_PARSE_OPTIONS = {
  ecmaVersion: 'latest',
  sourceType: 'module',
  allowAwaitOutsideFunction: true,
  allowHashBang: true,
  allowImportExportEverywhere: false,
  locations: false,
} as const;

const routingToken = /\b(?:Function|eval)\b/;

/**
 * The loader's ESM Function/eval routing pass (`cachedTransformEsm` and template precomputation).
 * Shared so precomputed plans and live transforms choose identical helper names and edits.
 */
export function esmRoutingOnParsed(
  source: string,
  onFunctionHelper: (name: string) => void,
): TransformEsmOnParsed {
  return (program, helperNames, helpers) => {
    const functionHelper = helperNames.sameLength('Function'.length);
    onFunctionHelper(functionHelper);
    if (!routingToken.test(source)) return [];
    return collectRoutingEdits(program, {
      functionConstructor: functionHelper,
      evalIn: source,
      evalImport: helpers.dynamicImport,
      sloppy: false,
    });
  };
}

function buildEsmPlan(
  program: Program,
  suspending: readonly object[],
  source: string,
  markTopLevelAwaits: boolean,
  onParsed?: TransformEsmOnParsed,
): EsmTransformPlan {
  const helperNames = createSourceHelperNames(source);
  const helpers = createHelperNames(helperNames);
  const extraEdits = onParsed?.(program, helperNames, helpers) ?? [];
  const declarationPlan = planEsmDeclarations(program, source, helpers, (base) =>
    helperNames.unique(base),
  );
  const references = collectImportReferenceRewrites(
    program,
    source,
    declarationPlan.importedBindings,
    helpers,
  );
  const awaitSites =
    declarationPlan.hasTopLevelAwait && markTopLevelAwaits
      ? topLevelAwaitEdits(topLevelAwaitSites(program, source), helpers.topLevelAwait)
      : [];
  const context = collectAsyncContextWraps(suspending, source);
  return {
    // At an equal range the declaration plan's wrap is outermost, then context wraps, then guards.
    producers: [declarationPlan.edits, context.wraps, extraEdits, references, awaitSites],
    staticImports: declarationPlan.staticImports,
    hasTopLevelAwait: declarationPlan.hasTopLevelAwait,
    asyncContext: context.topLevel,
    linkedExports: declarationPlan.linkedExports,
    instantiationBody: declarationPlan.instantiationBody,
    needsGeneratorInstantiation: declarationPlan.needsGeneratorInstantiation,
    helpers,
  };
}

/**
 * Plans an ESM transform without rendering the body (template pack v5 precomputation).
 * Throws raw parse/planning errors so template build skips invalid files and live load throws.
 */
export function planEsm(
  source: string,
  markTopLevelAwaits = true,
  onParsed?: TransformEsmOnParsed,
): EsmTransformPlan {
  const { program, suspending } = parseNotingAsync(source, ESM_PARSE_OPTIONS);
  return buildEsmPlan(program, suspending, source, markTopLevelAwaits, onParsed);
}

/**
 * Transforms an ESM source into an async-function body. Parse failures throw here
 * (`ModuleLoadError` `SYNTAX_ERROR`): this frame is in the error's stack, as before the split.
 * `markTopLevelAwaits` false: no site record (a shared realm reports no unsettled entry).
 * `onPlanned` receives the plan the result is rendered from.
 */
export function transformEsm(
  source: string,
  id: string,
  markTopLevelAwaits = true,
  onParsed?: TransformEsmOnParsed,
  onPlanned?: (plan: EsmTransformPlan) => void,
): TransformResult {
  let program: Program;
  let suspending: readonly object[];
  try {
    ({ program, suspending } = parseNotingAsync(source, ESM_PARSE_OPTIONS));
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      id,
      `Failed to parse ESM source for ${id}: ${msg}`,
      id,
    );
  }
  const plan = buildEsmPlan(program, suspending, source, markTopLevelAwaits, onParsed);
  onPlanned?.(plan);
  return renderEsmTransform(source, plan, id);
}
