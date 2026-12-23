import { NotImplementedError } from '@riftydev/io/internal/primitives';
import {
  type ShadowRuntimeTier,
  builtinRecipeById,
  canReprojectShadowRecipe,
} from '@riftydev/shadow-registry/internal';
import type { Lockfile } from '../../linker.ts';
import { builtinRecipeForRequest, registryRecipeForResolution } from './admission.ts';
import {
  type ShadowSubstitutionPlan,
  attestBuiltinShadowSubstitution,
  createShadowSubstitutionLockfileTrace,
  planAppliedShadowSubstitutions,
  planShadowSubstitutionsFromLockfile,
  registryAcquisitionInstallPath,
  withRecipePackages,
} from './planner.ts';
import { assertRegistryShadowProjection } from './registry-projection.ts';

/** Select another host policy over verified current-catalog acquisition facts. */
export function reprojectShadowLockfile(written: Lockfile, runtimeTier: ShadowRuntimeTier) {
  const lockfile = withRecipePackages(written);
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
    const recipe = registryRecipeForResolution(
      builtinRecipeForRequest(
        fact.trigger.name,
        fact.trigger.requestedRange,
        undefined,
        undefined,
        fact.acquisition.version,
        runtimeTier,
      ),
      fact.acquisition.name,
      fact.acquisition.version,
    );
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
  if (replacements.length === 0) return { lockfile: written, replacements };
  const plan = planAppliedShadowSubstitutions(facts);
  const projected = recordShadowSubstitutionPlan(structuredClone(lockfile), plan);
  // The ordinary strict reader remains the authority for the derived receipt.
  planShadowSubstitutionsFromLockfile(projected);
  if (!written.rifty?.packages) return { lockfile: projected, replacements };
  const packages = { ...projected.packages };
  const own: Lockfile['packages'] = {};
  for (const path of Object.keys(written.rifty.packages)) {
    own[path] = packages[path]!;
    if (written.packages[path]) packages[path] = written.packages[path];
    else delete packages[path];
  }
  return {
    lockfile: { ...projected, packages, rifty: { ...projected.rifty!, packages: own } },
    replacements,
  };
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
