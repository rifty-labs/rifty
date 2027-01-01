import { isSharedRealm } from '../internal/pending-imports.ts';
import { coverage } from './coverage-edits.ts';
import { type EsmTransformPlan, renderEsmTransform, transformEsm } from './esm-ast.ts';
import type { PreparedEsmTransform } from './esm-job-types.ts';
import type { EsmTransformStore } from './esm-transform-store.ts';
import { collectRoutingEdits } from './function-construct-sites.ts';

const routingToken = /\b(?:Function|eval)\b/;

export interface EsmTransformCache {
  prepare(source: string, id: string): PreparedEsmTransform;
  /** One file's, or every one. */
  forget(id?: string): void;
}

/**
 * One loader generation's transforms: `transformEsm` (acorn parse + guard + walk) is the heaviest
 * per-module CPU step. Kept by id and checked against the text, so a changed source at the same
 * path cannot reuse a stale plan.
 */
export function createEsmTransformCache(store: EsmTransformStore | undefined): EsmTransformCache {
  const cache = new Map<
    string,
    {
      readonly source: string;
      readonly prepared: PreparedEsmTransform;
      readonly covered: unknown;
    }
  >();
  const cachedTransformEsm = (source: string, id: string): PreparedEsmTransform => {
    const hit = cache.get(id);
    if (hit?.source === source && hit.covered === coverage.edits) return hit.prepared;
    const markTopLevelAwaits = !isSharedRealm();
    const stored = store?.get(id, source, markTopLevelAwaits);
    let prepared: PreparedEsmTransform | undefined;
    if (stored !== undefined) {
      try {
        const transformed = renderEsmTransform(source, stored.plan, id);
        prepared = { transformed, functionHelper: stored.functionHelper };
      } catch {
        // A stored plan that does not render over this source is a miss.
      }
    }
    if (prepared === undefined) {
      let functionHelper = '';
      let plan: EsmTransformPlan | undefined;
      const transformed = transformEsm(
        source,
        id,
        markTopLevelAwaits,
        (program, helperNames, helpers) => {
          functionHelper = helperNames.sameLength('Function'.length);
          if (!routingToken.test(source)) return [];
          return collectRoutingEdits(program, {
            functionConstructor: functionHelper,
            evalIn: source,
            evalImport: helpers.dynamicImport,
            sloppy: false,
          });
        },
        store &&
          ((planned) => {
            plan = planned;
          }),
      );
      prepared = { transformed, functionHelper };
      if (plan !== undefined) store?.put(id, source, markTopLevelAwaits, { plan, functionHelper });
    }
    cache.set(id, { source, prepared, covered: coverage.edits });
    return prepared;
  };
  return {
    prepare: cachedTransformEsm,
    forget(id) {
      if (id === undefined) cache.clear();
      else cache.delete(id);
    },
  };
}
