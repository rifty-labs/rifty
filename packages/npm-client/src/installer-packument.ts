/** What an install reads from a packument beside the walk: npm's pick, and its record of a package
 * rifty substitutes. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { InstallOptions } from './installer.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type { Lockfile } from './linker.ts';
import { isPlainBakedRedirect } from './overrides.ts';
import type { Packument } from './registry.ts';
import { matchesRange, pickBestVersion } from './semver.ts';

/** npm-pick-manifest: `latest` wins over a higher version when the range admits it. */
export function pickPackumentVersion(
  { versions, 'dist-tags': tags }: Packument,
  range: string | null | undefined,
): string | null {
  const latest = tags?.latest;
  return latest !== undefined && versions[latest] !== undefined && matchesRange(latest, range)
    ? latest
    : pickBestVersion(Object.keys(versions), range);
}

/** The version npm would have saved for each named request that a plain baked redirect replaced. */
export async function resolveSubstitutedVersions(
  requests: Record<string, string>,
  rootName: string,
  opts: InstallOptions,
): Promise<Record<string, string>> {
  const versions: Record<string, string> = {};
  for (const name of opts.updateNames ?? []) {
    const range = requests[name];
    if (range === undefined || !isPlainBakedRedirect(name, range, rootName, opts)) continue;
    const signal = opts.signal === undefined ? {} : { signal: opts.signal };
    const packument =
      opts.packumentCache?.get(name) ?? (await opts.registry?.getPackument(name, signal));
    const version = packument && pickPackumentVersion(packument, range);
    if (!version) throw new Error(`No matching version for ${name}@${range}`);
    versions[name] = version;
  }
  return versions;
}

/** Packuments of the packages a recipe stands in for that `lockfile` does not record: npm's entry of
 * each is written from its own manifest. Without it real `npm ci` would take a lock that lacks the
 * package's platform binary, so there is no install without it. */
export async function loadSubstitutedPackuments(
  plan: ShadowSubstitutionPlan,
  lockfile: Lockfile,
  coveredPaths: ReadonlyMap<string, string>,
  opts: InstallOptions & Required<Pick<InstallOptions, 'packumentCache'>>,
): Promise<void> {
  const signal = opts.signal === undefined ? {} : { signal: opts.signal };
  for (const { trigger, materialization } of plan.substitutions) {
    const { installPath, version } = materialization;
    if ([coveredPaths.get(installPath), lockfile.packages[installPath]?.version].includes(version))
      continue;
    const packument =
      opts.packumentCache.get(trigger.name) ??
      (await opts.registry?.getPackument(trigger.name, signal));
    if (packument === undefined)
      throw new NotImplementedError(
        'npm-client.registry.packument',
        `registry unavailable for ${trigger.name}; required packument is not cached`,
      );
    const manifest = packument.versions[version];
    if (!manifest) throw new Error(`No matching version for ${trigger.name}@${version}`);
    if (!manifest.dist?.tarball)
      throw new Error(`Invalid package manifest ${trigger.name}@${version}: no dist.tarball field`);
    opts.packumentCache.set(trigger.name, packument);
  }
}
