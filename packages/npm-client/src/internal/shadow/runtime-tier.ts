import { NotImplementedError } from '@riftydev/io/internal/primitives';
import {
  type ShadowRuntimeTier,
  builtinRecipeById,
  canReprojectShadowRecipe,
} from '@riftydev/shadow-registry/internal';
import type { Lockfile } from '../../linker.ts';
import { substitutionRecipe } from './admission.ts';
import {
  type ShadowSubstitutionPlan,
  attestBuiltinShadowSubstitution,
  createShadowSubstitutionLockfileTrace,
  planAppliedShadowSubstitutions,
  planShadowSubstitutionsFromLockfile,
  registryAcquisitionInstallPath,
} from './planner.ts';
import { assertRegistryShadowProjection } from './registry-projection.ts';

/** Select another host policy over verified current-catalog acquisition facts. */
export function reprojectShadowLockfile(lockfile: Lockfile, runtimeTier: ShadowRuntimeTier) {
  const prior = planShadowSubstitutionsFromLockfile(lockfile);
  const replacements: Array<{
    readonly installPath: string;
    readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  }> = [];
  const facts = prior.substitutions.map((fact) => {
    const from = builtinRecipeById(fact.substitutionId, fact.trigger.version);
    if (from?.runtimeTier === undefined || from.runtimeTier === runtimeTier) return fact;
    if (fact.acquisition.kind !== 'registry')
      throw new NotImplementedError('shadow-registry.runtime-tier.source');
    const recipe = substitutionRecipe(fact.trigger.name, fact.trigger.version, runtimeTier);
    if (!recipe || !canReprojectShadowRecipe(from, recipe))
      throw new NotImplementedError(
        'shadow-registry.runtime-tier.source',
        'tier changes must retain the same source and bin placement',
      );
    const entry = lockfile.packages[registryAcquisitionInstallPath(fact)];
    if (!entry) throw new TypeError('attested acquisition entry is missing');
    assertRegistryShadowProjection(recipe, entry);
    replacements.push({
      installPath: fact.materialization.installPath,
      files: recipe.materialization.files,
    });
    return attestBuiltinShadowSubstitution({
      substitutionId: recipe.id,
      trigger: fact.trigger,
      installPath: fact.materialization.installPath,
      acquisition: fact.acquisition,
    });
  });
  if (replacements.length === 0) return { lockfile, replacements };
  const plan = planAppliedShadowSubstitutions(facts);
  const projected = recordShadowSubstitutionPlan(structuredClone(lockfile), plan);
  // The ordinary strict reader remains the authority for the derived receipt.
  planShadowSubstitutionsFromLockfile(projected);
  return { lockfile: projected, replacements };
}

/** One receipt writer for installs and current-catalog tier projection. */
export function recordShadowSubstitutionPlan(
  lockfile: Lockfile,
  plan: ShadowSubstitutionPlan,
): Lockfile {
  if (!Object.isFrozen(plan) || !Object.isFrozen(plan.substitutions)) {
    throw new TypeError('trusted installer shadow plan invariant failed');
  }
  for (const substitution of plan.substitutions) {
    const entry = lockfile.packages[substitution.materialization.installPath];
    if (entry?.version !== substitution.materialization.version) {
      throw new TypeError(`shadow substitution ${substitution.substitutionId} entry drifted`);
    }
    entry.riftyShadowRecipe = substitution.substitutionId;
  }
  // npm keeps the prior lock's: of a substitute that has left.
  const { rifty: _prior, ...own } = lockfile;
  if (plan.substitutions.length === 0) return own;
  return {
    ...own,
    rifty: {
      shadowSubstitutions: createShadowSubstitutionLockfileTrace(plan, lockfile),
    },
  };
}
