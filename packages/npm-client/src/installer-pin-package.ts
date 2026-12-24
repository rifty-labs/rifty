import type { FetchAndUnpackResult } from './fetch-and-unpack.ts';
import type { PinnedPackage, ResolvedPin } from './installer-walk.ts';
import { attestBuiltinShadowSubstitution } from './internal/shadow/planner.ts';
import {
  assertRegistryShadowEmbeddedManifests,
  pinnedShadowSubstitutions,
  shadowMaterializationInstallPath,
} from './internal/shadow/substitution.ts';
import { normalizePackageBin } from './package-bin.ts';
import { twinBin } from './twin-bin.ts';
import { extractPackageTarGz, syntheticTree } from './unpacker.ts';

export type PinAcquisitionResult =
  | Readonly<{ kind: 'synthetic' }>
  | Readonly<{ kind: 'tarball'; result: FetchAndUnpackResult }>;

/**
 * Adapter: `ResolvedPin × tarballBytes × actualIntegrity → PinnedPackage`. The
 * single assembly point for both sources — before D-F this was copy-pasted and
 * had drifted on peer-deps hydration.
 */
export async function pinToPackage(
  pin: ResolvedPin,
  acquisition: PinAcquisitionResult,
  installPath: string,
): Promise<PinnedPackage> {
  const { files, modes } =
    acquisition.kind === 'synthetic'
      ? syntheticTree(pin.shadow!.recipe.materialization.files)
      : await extractPackageTarGz(acquisition.result.bytes);
  const embeddedDependencies = assertRegistryShadowEmbeddedManifests(pin, files, installPath);
  const bin = normalizePackageBin(
    pin.registryName ?? pin.name,
    pin.shadow
      ? pin.shadow.acquisition.kind === 'registry'
        ? undefined
        : { ...pin.shadow.recipe.materialization.bin }
      : (pin.bin ?? twinBin(pin.registryName ?? pin.name, files)),
  );
  const pkg: PinnedPackage = {
    name: pin.name,
    ...(pin.registryName === undefined ? {} : { registryName: pin.registryName }),
    version: pin.version,
    files,
    ...(Object.keys(modes).length === 0 ? {} : { modes }),
    dependencies: pin.dependencies,
    ...(bin === undefined ? {} : { bin }),
    resolved: pin.resolved,
    installPath,
    ...(acquisition.kind === 'tarball' ? { integrity: acquisition.result.integrity } : {}),
    ...(Object.keys(pin.optionalDependencies).length > 0
      ? { optionalDependencies: pin.optionalDependencies }
      : {}),
    ...(pin.hasInstallScript ? { hasInstallScript: true as const } : {}),
    ...(pin.cpu !== undefined ? { cpu: pin.cpu } : {}),
    ...(pin.os !== undefined ? { os: pin.os } : {}),
  };
  if (pin.peerDependencies && Object.keys(pin.peerDependencies).length > 0) {
    pkg.peerDependencies = pin.peerDependencies;
  }
  if (pin.peerDependenciesMeta) pkg.peerDependenciesMeta = pin.peerDependenciesMeta;
  if (pin.shadow) {
    const materializationInstallPath = shadowMaterializationInstallPath(
      installPath,
      pin.name,
      pin.shadow.recipe.materialization.name,
    );
    const fact = attestBuiltinShadowSubstitution({
      substitutionId: pin.shadow.recipe.id,
      trigger: pin.shadow.trigger,
      installPath: materializationInstallPath,
      acquisition:
        pin.shadow.acquisition.kind === 'synthetic'
          ? { kind: 'synthetic' }
          : {
              kind: 'registry',
              name: pin.shadow.acquisition.name,
              version: pin.shadow.acquisition.version,
              resolved: pin.shadow.acquisition.resolved,
              integrity:
                acquisition.kind === 'tarball'
                  ? acquisition.result.integrity
                  : pin.shadow.acquisition.integrity!,
            },
    });
    pinnedShadowSubstitutions.set(pkg, {
      substitution: fact,
      ...(embeddedDependencies.length === 0 &&
      !(
        pin.shadow.recipe.acquisition.kind === 'registry' &&
        pin.shadow.recipe.acquisition.dependencyProjection === null
      )
        ? {}
        : {
            embeddedSource: {
              acquisitionInstallPath: installPath,
              dependencies: embeddedDependencies,
              ...(pin.shadow.recipe.acquisition.kind === 'registry' &&
              pin.shadow.recipe.acquisition.dependencyProjection === null
                ? { projection: pin.shadow.projection }
                : {}),
            },
          }),
    });
  }
  return pkg;
}
