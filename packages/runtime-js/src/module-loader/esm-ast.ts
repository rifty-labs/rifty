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
import { parse as acornParse } from 'acorn';
import { type SourceHelperNames, createSourceHelperNames } from './cjs-source-rewrite.ts';
import { ModuleLoadError } from './errors.ts';
import {
  type EsmDeclarationPlan,
  type LinkedExports,
  type TransformHelperNames,
  planEsmDeclarations,
} from './esm-declaration-plan.ts';
import { type EsmEdit, applyEdits } from './esm-edits.ts';
import { collectImportReferenceRewrites } from './esm-import-references.ts';
import { topLevelAwaitEdits, topLevelAwaitSites } from './esm-tla-sites.ts';

export type {
  LinkedExports,
  LinkedImportBinding,
  LinkedImportRequirement,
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
  /** 1-based body-line -> 1-based pre-rewrite source line. `0` means generated code. */
  readonly lineMap: readonly number[];
  /** Every static import / re-export specifier — preloaded by the caller. */
  readonly staticImports: readonly string[];
  /** True when module evaluation itself can suspend (nested functions excluded). */
  readonly hasTopLevelAwait: boolean;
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
    rebuildExports: names.unique('__rebuildExports'),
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

export interface TransformEsmPrepared {
  readonly program?: Program;
  readonly helperNames?: SourceHelperNames;
  readonly extraEdits?: readonly EsmEdit[];
}

export function parseEsmProgram(source: string, id: string): Program {
  try {
    return acornParse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowHashBang: true,
      allowImportExportEverywhere: false,
      locations: false,
    });
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    throw new ModuleLoadError(
      'SYNTAX_ERROR',
      id,
      `Failed to parse ESM source for ${id}: ${msg}`,
      id,
    );
  }
}

function planWithHelperNames(
  program: Program,
  source: string,
  helperNames: SourceHelperNames,
): { readonly helpers: TransformHelperNames; readonly declarationPlan: EsmDeclarationPlan } {
  const helpers = createHelperNames(helperNames);
  const declarationPlan = planEsmDeclarations(program, source, helpers, (base) =>
    helperNames.unique(base),
  );
  return { helpers, declarationPlan };
}

/**
 * Transforms an ESM source into an async-function body.
 */
/** `markTopLevelAwaits` false: no site record (a shared realm reports no unsettled entry). */
export function transformEsm(
  source: string,
  id: string,
  markTopLevelAwaits = true,
  prepared?: TransformEsmPrepared,
): TransformResult {
  const program = prepared?.program ?? parseEsmProgram(source, id);
  const helperNames = prepared?.helperNames ?? createSourceHelperNames(source);

  const { helpers, declarationPlan } = planWithHelperNames(program, source, helperNames);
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
  const extraEdits = prepared?.extraEdits;
  const producers =
    extraEdits !== undefined && extraEdits.length > 0
      ? [declarationPlan.edits, extraEdits, references, awaitSites]
      : [declarationPlan.edits, references, awaitSites];
  // Rank: at an equal range the declaration plan's wrap is outermost, then guard wraps.
  const applied = applyEdits(source, producers);
  const body = `${helpers.rebuildExports}();\n${applied.body}`;
  return {
    body,
    lineMap: [0, ...applied.lineMap],
    staticImports: declarationPlan.staticImports,
    hasTopLevelAwait: declarationPlan.hasTopLevelAwait,
    linkedExports: declarationPlan.linkedExports,
    instantiationBody: declarationPlan.instantiationBody,
    needsGeneratorInstantiation: declarationPlan.needsGeneratorInstantiation,
    helpers,
  };
}
