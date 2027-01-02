import { isSharedRealm } from '../internal/pending-imports.ts';
import { coverage } from './coverage-edits.ts';
import {
  type EsmTransformPlan,
  esmRoutingOnParsed,
  renderEsmTransform,
  transformEsm,
} from './esm-ast.ts';
import type { PreparedEsmTransform } from './esm-job-types.ts';
import type { EsmPlanRecord } from './esm-plan-record.ts';
import type { EsmTransformStore } from './esm-transform-store.ts';

export type EsmTransformSource = 'precomputed' | 'store' | 'live';

export interface EsmTransformCache {
  prepare(
    source: string,
    id: string,
    precomputedPlan?: EsmPlanRecord | (() => EsmPlanRecord | undefined),
  ): PreparedEsmTransform;
  /** One file's, or every one. */
  forget(id?: string): void;
}

/**
 * One loader generation's transforms: `transformEsm` (acorn parse + guard + walk) is the heaviest
 * per-module CPU step. Kept by id and checked against the text, so a changed source at the same
 * path cannot reuse a stale plan.
 */
export function createEsmTransformCache(
  store: EsmTransformStore | undefined,
  onTransform?: (source: EsmTransformSource) => void,
): EsmTransformCache {
  const cache = new Map<
    string,
    {
      readonly source: string;
      readonly prepared: PreparedEsmTransform;
      readonly covered: unknown;
    }
  >();
  const cachedTransformEsm = (
    source: string,
    id: string,
    precomputedPlan?: EsmPlanRecord | (() => EsmPlanRecord | undefined),
  ): PreparedEsmTransform => {
    const hit = cache.get(id);
    if (hit?.source === source && hit.covered === coverage.edits) return hit.prepared;
    const markTopLevelAwaits = !isSharedRealm();
    let prepared: PreparedEsmTransform | undefined;
    // Precomputed template plans are compiled with `markTopLevelAwaits = true`.
    if (markTopLevelAwaits && precomputedPlan !== undefined) {
      let record: EsmPlanRecord | undefined;
      try {
        record = typeof precomputedPlan === 'function' ? precomputedPlan() : precomputedPlan;
      } catch {
        record = undefined;
      }
      if (record !== undefined) {
        try {
          const transformed = renderEsmTransform(source, record.plan, id);
          prepared = { transformed, functionHelper: record.functionHelper };
          onTransform?.('precomputed');
        } catch {
          // A precomputed plan that does not render over this source is a miss.
        }
      }
    }
    if (prepared === undefined) {
      const stored = store?.get(id, source, markTopLevelAwaits);
      if (stored !== undefined) {
        try {
          const transformed = renderEsmTransform(source, stored.plan, id);
          prepared = { transformed, functionHelper: stored.functionHelper };
          onTransform?.('store');
        } catch {
          // A stored plan that does not render over this source is a miss.
        }
      }
    }
    if (prepared === undefined) {
      let functionHelper = '';
      let plan: EsmTransformPlan | undefined;
      const transformed = transformEsm(
        source,
        id,
        markTopLevelAwaits,
        esmRoutingOnParsed(source, (name) => {
          functionHelper = name;
        }),
        store &&
          ((planned) => {
            plan = planned;
          }),
      );
      prepared = { transformed, functionHelper };
      onTransform?.('live');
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
