import { NotImplementedError } from '@riftydev/io';
import { builtinRecipeById } from '@riftydev/shadow-registry/internal';
import type { Lockfile } from '../../linker.ts';
import { type ShadowSubstitutionPlan, createShadowSubstitutionLockfileTrace } from './planner.ts';

/** One receipt writer for installs and current-catalog tier projection. */
export function recordShadowSubstitutionPlan(
  lockfile: Lockfile,
  plan: ShadowSubstitutionPlan,
): Lockfile {
  if (!Object.isFrozen(plan) || !Object.isFrozen(plan.substitutions)) {
    throw new TypeError('trusted installer shadow plan invariant failed');
  }
  for (const substitution of plan.substitutions) {
    const recipe = builtinRecipeById(substitution.substitutionId, substitution.trigger.version);
    if (!recipe) {
      throw new NotImplementedError(
        `shadow-registry.substitutionRecipe.${substitution.substitutionId}`,
      );
    }
    let entry = lockfile.packages[substitution.materialization.installPath];
    if (!entry) {
      entry = { version: substitution.materialization.version };
      lockfile.packages[substitution.materialization.installPath] = entry;
    } else if (entry.version !== substitution.materialization.version) {
      throw new TypeError(`shadow substitution ${substitution.substitutionId} entry drifted`);
    }
    if (Object.keys(recipe.materialization.bin).length === 0) Reflect.deleteProperty(entry, 'bin');
    else entry.bin = { ...recipe.materialization.bin };
    entry.riftyShadowRecipe = substitution.substitutionId;
  }
  if (plan.substitutions.length === 0) return lockfile;
  return {
    ...lockfile,
    rifty: {
      shadowSubstitutions: createShadowSubstitutionLockfileTrace(plan, lockfile),
    },
  };
}
