import { NotImplementedError } from '@riftydev/io/internal/primitives';
import {
  type BuiltinShadowSubstitutionRecipe,
  type ShadowRuntimeTier,
  builtinRecipeForTier,
  specializeShadowRecipe,
} from '@riftydev/shadow-registry/internal';
import type { Packument } from '../../registry.ts';
import { matchesRange } from '../../semver.ts';

/** Whether the only substitute there is stands in for another version: npm has to pick again. */
export function isOutOfReach(
  name: string,
  version: string | undefined,
  runtimeTier: ShadowRuntimeTier | undefined,
): boolean {
  const recipe = builtinRecipeForTier(name, runtimeTier);
  return (
    recipe !== undefined &&
    recipe.admission.kind !== 'requested-range' &&
    version !== recipe.trigger.version
  );
}

/** False: there is a substitute of this version, and it is known not to do. */
export function isProven(
  name: string,
  version: string | undefined,
  runtimeTier: ShadowRuntimeTier | undefined,
): boolean {
  const { provenRange } = builtinRecipeForTier(name, runtimeTier)?.admission ?? {};
  return !provenRange || (version !== undefined && matchesRange(version, provenRange));
}

/** What stands in for `name@version`. A recipe for one version refuses any other. */
export function substitutionRecipe(
  name: string,
  version: string,
  runtimeTier: ShadowRuntimeTier | undefined,
): BuiltinShadowSubstitutionRecipe | undefined {
  const recipe = builtinRecipeForTier(name, runtimeTier);
  if (recipe === undefined) return undefined;
  if (isOutOfReach(name, version, runtimeTier)) {
    throw new NotImplementedError(
      recipe.admission.unsupportedFeature,
      `${tierOf(recipe)}cannot run lock pin ${version}: substitutes ${name}@${recipe.trigger.version} only`,
    );
  }
  if (!isProven(name, version, runtimeTier))
    throw new NotImplementedError(
      `shadow-registry.${name}@${version}`,
      `internals shim is proven for ${twinOf(recipe)}@${recipe.admission.provenRange} only — see docs/public/compat/incompatible-packages.md`,
    );
  return specializeShadowRecipe(recipe, version);
}

/** Refused before the registry is asked. */
export function assertAdmitted(
  name: string,
  wanted: string,
  runtimeTier: ShadowRuntimeTier | undefined,
): void {
  const recipe = builtinRecipeForTier(name, runtimeTier);
  if (recipe) assertShadowRecipeAdmission(recipe, wanted);
}

/** A package with a substitute for one version has only that one to pick from. */
export function admittedPackument(
  packument: Packument,
  runtimeTier: ShadowRuntimeTier | undefined,
): Packument {
  const { name } = packument;
  const recipe = builtinRecipeForTier(name, runtimeTier);
  if (recipe === undefined || recipe.admission.kind === 'requested-range') return packument;
  const { version } = recipe.trigger;
  const manifest = packument.versions[version];
  if (manifest === undefined)
    throw new Error(`Packument missing version manifest ${name}@${version}`);
  const tags = Object.keys({ latest: '', ...packument['dist-tags'] });
  return {
    ...packument,
    versions: { [version]: manifest },
    'dist-tags': Object.fromEntries(tags.map((tag) => [tag, version])),
  };
}

export function assertShadowRecipeAdmission(
  recipe: Readonly<{
    trigger: Pick<BuiltinShadowSubstitutionRecipe['trigger'], 'name' | 'version'>;
    admission: BuiltinShadowSubstitutionRecipe['admission'];
    runtimeTier?: ShadowRuntimeTier;
  }>,
  requestedRange: string | null,
): void {
  if (recipe.admission.kind === 'requested-range') return;
  const admitted =
    recipe.admission.kind === 'semver-admits'
      ? matchesRange(recipe.trigger.version, requestedRange)
      : requestedRange === recipe.trigger.version;
  if (admitted) return;
  throw new NotImplementedError(
    recipe.admission.unsupportedFeature,
    `${tierOf(recipe)}${recipe.trigger.name}@${requestedRange ?? '*'} refused: substitutes ${recipe.trigger.name}@${recipe.trigger.version}; admission rule ${recipe.admission.kind}`,
  );
}

const tierOf = ({ runtimeTier }: { readonly runtimeTier?: ShadowRuntimeTier }) =>
  runtimeTier === 'no-coi' ? 'no-COI ' : '';

const twinOf = ({ acquisition, trigger }: BuiltinShadowSubstitutionRecipe) =>
  acquisition.kind === 'registry' ? acquisition.name : trigger.name;
