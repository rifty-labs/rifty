import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type {
  BuiltinShadowSubstitutionRecipe,
  ShadowRegistryDependencyProjection,
} from '@riftydev/shadow-registry/internal';
import type { VersionManifest } from '../../registry.ts';

/** Registry-owned metadata for a range recipe; never an admission allowlist. */
export function registryMetadataProjection(manifest: {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly bundleDependencies?: unknown;
  readonly bundledDependencies?: unknown;
}): ShadowRegistryDependencyProjection {
  const dependencies = { ...manifest.dependencies };
  const optionalDependencies = { ...manifest.optionalDependencies };
  const normalize = (value: unknown): string[] => {
    if (value === undefined || value === false) return [];
    if (value === true)
      return [
        ...new Set([...Object.keys(dependencies), ...Object.keys(optionalDependencies)]),
      ].sort();
    if (!Array.isArray(value) || value.some((name) => typeof name !== 'string'))
      throw new TypeError('registry bundleDependencies must be names or a boolean');
    const names = [...new Set(value as string[])].sort();
    if (names.some((name) => !(name in dependencies) && !(name in optionalDependencies)))
      throw new TypeError('registry bundled dependency has no dependency range');
    return names;
  };
  const aliases = [manifest.bundleDependencies, manifest.bundledDependencies]
    .filter((value) => value !== undefined)
    .map(normalize);
  if (aliases.length === 2 && JSON.stringify(aliases[0]) !== JSON.stringify(aliases[1]))
    throw new TypeError('registry bundled dependency aliases disagree');
  return {
    dependencies,
    optionalDependencies,
    peerDependencies: { ...manifest.peerDependencies },
    omittedOptionalDependencies: {},
    bundledDependencies: aliases[0] ?? [],
    unsupportedFeature: 'npm-client.registry.metadata',
  };
}

function exactStringRecord(actual: unknown, expected: Readonly<Record<string, string>>): boolean {
  if (actual === undefined) return Object.keys(expected).length === 0;
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return false;
  const entries = Object.entries(actual as Record<string, unknown>);
  return (
    entries.length === Object.keys(expected).length &&
    entries.every(([name, range]) => typeof range === 'string' && expected[name] === range)
  );
}

function exactStringMembership(actual: unknown, expected: readonly string[]): boolean {
  if (actual === undefined) return expected.length === 0;
  if (!Array.isArray(actual) || actual.some((name) => typeof name !== 'string')) return false;
  const actualNames = new Set(actual as string[]);
  return (
    actualNames.size === actual.length &&
    actualNames.size === expected.length &&
    expected.every((name) => actualNames.has(name))
  );
}

/** `isPlaced`: of a twin in the tree, which can be without what the recipe omits. */
export function assertRegistryShadowProjection(
  recipe: BuiltinShadowSubstitutionRecipe,
  manifest: Pick<VersionManifest, 'dependencies' | 'optionalDependencies' | 'peerDependencies'> & {
    readonly bundleDependencies?: unknown;
    readonly bundledDependencies?: unknown;
  },
  isPlaced = false,
): ShadowRegistryDependencyProjection {
  if (recipe.acquisition.kind !== 'registry') {
    throw new TypeError(`shadow recipe ${recipe.id} has no registry acquisition`);
  }
  const projection = recipe.acquisition.dependencyProjection;
  if (projection === null) {
    const its = registryMetadataProjection(manifest);
    const out = new Set(recipe.acquisition.leftOut);
    const split = (isOut: boolean) =>
      Object.fromEntries(
        Object.entries(its.optionalDependencies).filter(([name]) => out.has(name) === isOut),
      );
    return { ...its, optionalDependencies: split(false), omittedOptionalDependencies: split(true) };
  }
  const bundleAliases = [manifest.bundleDependencies, manifest.bundledDependencies].filter(
    (value) => value !== undefined,
  );
  const expectedOptionalDependencies = {
    ...projection.optionalDependencies,
    ...projection.omittedOptionalDependencies,
  };
  const matches =
    exactStringRecord(manifest.dependencies, projection.dependencies) &&
    (exactStringRecord(manifest.optionalDependencies, expectedOptionalDependencies) ||
      (isPlaced &&
        exactStringRecord(manifest.optionalDependencies, projection.optionalDependencies))) &&
    exactStringRecord(manifest.peerDependencies, projection.peerDependencies) &&
    (bundleAliases.length === 0
      ? projection.bundledDependencies.length === 0
      : bundleAliases.every((value) =>
          exactStringMembership(value, projection.bundledDependencies),
        ));
  if (matches) return projection;
  throw new NotImplementedError(
    projection.unsupportedFeature,
    `shadow recipe ${recipe.id} registry dependency projection drifted`,
  );
}
