/**
 * Resolution sources (extracted from installer.ts, move-only): lockfile
 * replay, live registry resolve, and the per-edge incremental mix
 * (`chooseSource`/`createIncrementalSource`) that picks between them.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { pinnedEntryForParent, readExistingLockfile } from './installer-lockfile-reader.ts';
import { lockfileStringArray, lockfileStringMap } from './installer-lockfile-replay.ts';
import {
  assertNoPackageInstallScripts,
  hasInstallScript,
  installScriptRefusal,
  requiredDependencyEdges,
} from './installer-request.ts';
import {
  type ResolutionSource,
  type ResolveContext,
  type ResolvedPin,
  lockfileReuseDecision,
  rangeIsUnconstrained,
  registryOwnsIncrementalMiss,
} from './installer-walk.ts';
import type { InstallOptions, InstallResolution } from './installer.ts';
import {
  builtinRecipeForRequest,
  registryRecipeForResolution,
} from './internal/shadow/admission.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import { registryShadowEmbeddedSourcesFromLockfile } from './internal/shadow/planner.ts';
import { assertRegistryShadowProjection } from './internal/shadow/registry-projection.ts';
import {
  type SubstitutionReporter,
  replayedShadowFact,
  shadowMaterializationInstallPath,
  syntheticManifest,
  syntheticResolvedIdentity,
} from './internal/shadow/substitution.ts';
import type { Lockfile } from './linker.ts';
import { assertNativeSupported } from './native-gate.ts';
import {
  isPlainBakedRedirect,
  resolveEffectivePackageRequest,
  userOverrideSpec,
} from './overrides.ts';
import type { Packument, VersionManifest } from './registry.ts';
import { matchesRange, pickBestVersion } from './semver.ts';
import { Semaphore } from './utils/semaphore.ts';

export interface SourcePlan {
  readonly source: ResolutionSource;
  readonly resolution: () => InstallResolution;
  /** Lock entries this install substitutes for without replacing the request they answer. */
  readonly coveredPaths: ReadonlySet<string>;
  readonly dependencies: Record<string, string>;
  readonly optionalDependencies: Record<string, string>;
}

/** Pick per-edge lockfile replay or fresh metadata resolution. */
export function chooseSource(
  writtenLockfile: Lockfile | null,
  existingLockfile: Lockfile | null,
  existingShadowPlan: ShadowSubstitutionPlan | null,
  dependencies: Record<string, string>,
  optionalDependencies: Record<string, string>,
  opts: InstallOptions,
  substitutions: SubstitutionReporter,
): SourcePlan {
  if (existingLockfile) {
    if (!existingShadowPlan) throw new TypeError('decoded lockfile shadow plan is missing');
    const incremental = createIncrementalSource(
      writtenLockfile,
      existingLockfile,
      existingShadowPlan,
      opts,
      substitutions,
    );
    return {
      source: incremental.source,
      resolution: incremental.resolution,
      coveredPaths: incremental.coveredPaths,
      dependencies,
      optionalDependencies,
    };
  }
  return {
    source: createRegistrySource(opts, substitutions),
    resolution: () => 'metadata',
    coveredPaths: new Set(),
    dependencies,
    optionalDependencies,
  };
}

/** Covered edges replay; only uncovered or policy-drifted frontiers use metadata. */
function createIncrementalSource(
  writtenLockfile: Lockfile | null,
  lockfile: Lockfile,
  shadowPlan: ShadowSubstitutionPlan,
  opts: InstallOptions,
  substitutions: SubstitutionReporter,
): Readonly<Pick<SourcePlan, 'source' | 'resolution' | 'coveredPaths'>> {
  const locked = createLockfileSource(lockfile, shadowPlan, opts, substitutions);
  const registry = createRegistrySource(opts, substitutions);
  let metadataUsed = false;
  const coveredPaths = new Set<string>();
  const useRegistry = (name: string, range: string | null, ctx: ResolveContext): boolean => {
    if (!opts.frozenLockfile && ctx.parentOrigin === 'root' && opts.updateNames?.includes(name))
      return true;
    const { override } = resolveEffectivePackageRequest(
      name,
      range,
      ctx.parentName,
      opts.overrides,
      opts.runtimeTier,
    );
    if (
      writtenLockfile !== null &&
      override?.source === 'baked' &&
      substitutesLockedPackage(writtenLockfile, name, range, ctx, opts)
    )
      coveredPaths.add(
        pinnedEntryForParent(writtenLockfile, name, ctx.parentLockfilePath)!.installPath,
      );
    const decision = lockfileReuseDecision(
      lockfile,
      shadowPlan,
      name,
      range,
      ctx,
      opts.overrides,
      opts.runtimeTier,
    );
    if (decision.kind !== 'miss') return false;
    // `npm ci` never re-resolves: only a substitution the lock does not record reads metadata.
    if (opts.frozenLockfile && !substitutesLockedPackage(lockfile, name, range, ctx, opts))
      throw lockfileOutOfSync(lockfile, name, range, ctx, decision.reason, opts.overrides);
    return registryOwnsIncrementalMiss(decision, ctx);
  };

  return {
    source: {
      lockedPeer: (name, ctx) => locked.lockedPeer?.(name, ctx),
      prefetch(name, range, ctx): void {
        // Advisory warm-up only: resolve owns every error in its boundary
        // (an optional edge's admission throw here would escape the optional
        // catch and fail the install npm would warn-and-skip).
        try {
          if (!useRegistry(name, range, ctx)) return;
          metadataUsed = true;
          registry.prefetch?.(name, range, ctx);
        } catch {
          /* resolve re-raises in the correct error-order slot */
        }
      },
      async resolve(name, range, ctx, onSelection): Promise<ResolvedPin> {
        if (useRegistry(name, range, ctx)) {
          metadataUsed = true;
          const version = lockedTriggerPin(lockfile, name, range, ctx, opts);
          const pin = await registry.resolve(name, range, ctx, onSelection, version);
          // A substitute goes beside the package the lock has it for.
          const covered = pinnedEntryForParent(lockfile, name, ctx.parentLockfilePath)?.installPath;
          return covered !== undefined && coveredPaths.has(covered)
            ? { ...pin, installPath: covered.slice(0, -name.length) + pin.name }
            : pin;
        }
        return await locked.resolve(name, range, ctx, onSelection);
      },
    },
    resolution: () => (metadataUsed ? 'metadata' : 'lockfile'),
    coveredPaths,
  };
}

/** rifty's own substitution over a request npm's lock does cover, or a companion it adds itself. */
export function substitutesLockedPackage(
  lockfile: Lockfile,
  name: string,
  range: string | null,
  ctx: ResolveContext,
  opts: Pick<InstallOptions, 'overrides' | 'runtimeTier'>,
): boolean {
  if (ctx.companionTriggerVersion !== undefined) return true;
  const entry = pinnedEntryForParent(lockfile, name, ctx.parentLockfilePath)?.entry;
  if (entry === undefined || (entry.name ?? name) !== name) return false;
  const { override } = resolveEffectivePackageRequest(
    name,
    range,
    ctx.parentName,
    opts.overrides,
    opts.runtimeTier,
  );
  const spec = userOverrideSpec(name, ctx.parentName, opts.overrides) ?? range;
  return (
    override?.source !== 'user' && (rangeIsUnconstrained(spec) || matchesRange(entry.version, spec))
  );
}

/** npm ci's refusal. An optional edge the lock itself records but could not install is a skip. */
function lockfileOutOfSync(
  lockfile: Lockfile,
  name: string,
  range: string | null,
  ctx: ResolveContext,
  reason: 'missing-entry' | 'range-drift',
  overrides: InstallOptions['overrides'],
): Error {
  const root = lockfile.packages[''];
  const recorded =
    ctx.parentOrigin !== 'root' ||
    [root?.dependencies, root?.devDependencies, root?.optionalDependencies].some(
      (edges) => edges?.[name] === range,
    );
  const locked = pinnedEntryForParent(lockfile, name, ctx.parentLockfilePath)?.entry.version;
  const spec = `${name}@${userOverrideSpec(name, ctx.parentName, overrides) ?? range ?? '*'}`;
  return Object.assign(
    new Error(
      `\`npm ci\` can only install packages when your package.json and package-lock.json are in sync. Please update your lock file with \`npm install\` before continuing. ${
        locked !== undefined
          ? `Invalid: lock file's ${name}@${locked} does not satisfy ${spec}`
          : `Missing: ${spec} from lock file`
      }`,
    ),
    {
      code: 'EUSAGE' as const,
      packageName: name,
      reason: reason === 'missing-entry' && !recorded ? ('root-drift' as const) : reason,
    },
  );
}

/**
 * Lockfile-replay source. Walks up the recorded parent scope and validates the
 * current edge range. The matched key is a preferred path; mixed traversal may
 * relocate it when another identity now owns that slot.
 *
 * Throws `EBROKENLOCK` on a missing or malformed (no `resolved`/`integrity`)
 * entry: the contract is "lockfile is authoritative or it's an error".
 * Returning `null` would leave a partial set that reads as network slowness.
 */
function createLockfileSource(
  lockfile: Lockfile,
  shadowPlan: ShadowSubstitutionPlan,
  opts: InstallOptions,
  substitutions: SubstitutionReporter,
): ResolutionSource {
  const embeddedSources = registryShadowEmbeddedSourcesFromLockfile(lockfile, shadowPlan);
  return {
    lockedPeer(name, { parentLockfilePath }) {
      const version = pinnedEntryForParent(lockfile, name, parentLockfilePath)?.entry.version;
      const meta = lockfile.packages[parentLockfilePath]?.peerDependenciesMeta?.[name];
      return version === undefined ? undefined : { version, optional: meta?.optional === true };
    },
    async resolve(name, range, ctx, onSelection): Promise<ResolvedPin> {
      // Apply the same retained redirect/user override as live resolution
      // before lookup. Synthetic catalog recipes keep their source identity
      // and are validated separately against the lockfile recipe trace.
      const {
        override,
        effectiveName,
        installName = effectiveName,
      } = resolveEffectivePackageRequest(
        name,
        range,
        ctx.parentName,
        opts.overrides,
        opts.runtimeTier,
      );
      const hit = pinnedEntryForParent(lockfile, installName, ctx.parentLockfilePath);
      const registryName = hit?.entry.name ?? installName;
      if (hit && typeof hit.entry.version === 'string')
        onSelection?.({ name: registryName, version: hit.entry.version });
      // Recorded-pin admission fact (ADR-0361); absent entry keeps the
      // request-shape throw ahead of the missing-entry EBROKENLOCK below.
      const recipe = builtinRecipeForRequest(
        name,
        range,
        ctx.parentName,
        opts.overrides,
        hit?.entry.version,
        opts.runtimeTier,
      );
      const synthetic = recipe?.acquisition.kind === 'synthetic' ? recipe : null;
      if (!hit) {
        throw Object.assign(
          new Error(
            `EBROKENLOCK: lockfile coverage gap — '${effectiveName}' is reachable from the dep graph but missing from package-lock.json (searched walk-up from recorded parent path '${ctx.parentLockfilePath}'). Delete the lockfile and re-install.`,
          ),
          { code: 'EBROKENLOCK', packageName: effectiveName, reason: 'missing-entry' as const },
        );
      }
      const { entry, installPath } = hit;
      if (!entry.resolved || (!synthetic && !entry.integrity)) {
        throw Object.assign(
          new Error(
            `EBROKENLOCK: lockfile entry for '${effectiveName}' at '${installPath}' is malformed (missing ${
              !entry.resolved ? 'resolved' : 'integrity'
            }). Delete the lockfile and re-install.`,
          ),
          {
            code: 'EBROKENLOCK',
            packageName: effectiveName,
            reason: 'malformed-entry' as const,
          },
        );
      }
      const declaredDependencies = lockfileStringMap(
        entry.dependencies,
        'dependencies',
        effectiveName,
        installPath,
      );
      const peerDependencies = lockfileStringMap(
        entry.peerDependencies,
        'peerDependencies',
        effectiveName,
        installPath,
      );
      const optionalDependencies = lockfileStringMap(
        entry.optionalDependencies,
        'optionalDependencies',
        effectiveName,
        installPath,
      );
      const dependencies = requiredDependencyEdges(declaredDependencies, optionalDependencies);
      const bundled = Object.keys(declaredDependencies).filter(
        (dep) => pinnedEntryForParent(lockfile, dep, installPath)?.entry.inBundle,
      );
      const cpu = lockfileStringArray(entry.cpu, 'cpu', effectiveName, installPath);
      const os = lockfileStringArray(entry.os, 'os', effectiveName, installPath);
      if (!override) assertNativeSupported(registryName, entry.version, { cpu, os }, installPath);
      // TODO(backlog: npm-client/lockfile-replay-skips-lifecycle-gate) — `npm install` replay too.
      if (opts.frozenLockfile && !opts.ignoreScripts && entry.hasInstallScript && !recipe)
        throw Object.assign(installScriptRefusal(`${registryName}@${entry.version}`), {
          installPath,
        });
      // Override redirected to a target NAME the lockfile pins, but a moved
      // override RANGE (e.g. the baked table bumps, or a user edits `overrides`)
      // can leave the locked version stale. The live-resolve source would pick a
      // satisfying version; replay must NOT silently reuse a version the
      // current override no longer admits.
      if (override?.range && !matchesRange(entry.version, override.range)) {
        throw Object.assign(
          new Error(
            `EBROKENLOCK: override '${name}' → '${effectiveName}@${override.range}' but package-lock.json pins ${effectiveName}@${entry.version}, which no longer satisfies it. Delete the lockfile and re-install.`,
          ),
          {
            code: 'EBROKENLOCK',
            packageName: effectiveName,
            reason: 'override-range-drift' as const,
          },
        );
      }
      // ADR-0188: replay prints the same substitution line live-resolve does.
      if (override && override.source === 'baked' && override.name !== name) {
        substitutions.redirect(name, range, effectiveName, entry.version);
      }
      const shadowRecipe =
        synthetic ?? registryRecipeForResolution(recipe, effectiveName, entry.version);
      const shadowFact = shadowRecipe
        ? replayedShadowFact(
            shadowPlan,
            shadowRecipe,
            entry,
            shadowMaterializationInstallPath(
              installPath,
              effectiveName,
              shadowRecipe.materialization.name,
            ),
          )
        : undefined;
      if (shadowRecipe && !shadowFact) {
        throw Object.assign(
          new Error(
            `EBROKENLOCK: shadow substitution ${shadowRecipe.id} is missing its replay trace`,
          ),
          {
            code: 'EBROKENLOCK',
            packageName: effectiveName,
            reason: 'shadow-trace-drift' as const,
          },
        );
      }
      const embeddedSource =
        shadowRecipe?.acquisition.kind === 'registry'
          ? embeddedSources.find((source) => source.acquisitionInstallPath === installPath)
          : undefined;
      const projection =
        shadowRecipe && shadowFact?.substitutionId !== shadowRecipe.id
          ? assertRegistryShadowProjection(shadowRecipe, entry)
          : embeddedSource?.projection;
      if (synthetic) {
        substitutions.line(
          `npm: ${name}@${range ?? '*'} materialized from shadow registry (${synthetic.id})`,
        );
      }
      return {
        origin: 'lockfile',
        name: installName,
        ...(installName === registryName ? {} : { registryName }),
        version: entry.version,
        resolved: entry.resolved ?? syntheticResolvedIdentity(synthetic!),
        integrity: entry.integrity,
        dependencies,
        bin: entry.bin,
        peerDependencies,
        optionalDependencies,
        ...(entry.hasInstallScript === true ? { hasInstallScript: true as const } : {}),
        ...(bundled.length === 0 ? {} : { bundled }),
        ...(cpu === undefined ? {} : { cpu }),
        ...(os === undefined ? {} : { os }),
        installPath,
        ...(shadowRecipe
          ? {
              shadow: {
                recipe: shadowRecipe,
                ...(projection ? { projection } : {}),
                trigger: {
                  name,
                  requestedRange: range,
                  version: shadowRecipe.trigger.version,
                },
                acquisition:
                  shadowRecipe.acquisition.kind === 'synthetic'
                    ? ({ kind: 'synthetic' } as const)
                    : ({
                        kind: 'registry',
                        name: effectiveName,
                        version: entry.version,
                        resolved: entry.resolved!,
                        integrity: entry.integrity,
                      } as const),
                ...(embeddedSource === undefined
                  ? {}
                  : { expectedEmbeddedDependencies: embeddedSource.dependencies }),
              },
            }
          : {}),
      };
    },
  };
}

/**
 * ADR-0361: the lock's pin is the version authority. A range twin an npm lock does not record is
 * acquired at the lock's own trigger pin while that pin satisfies the edge (a stale pin re-resolves,
 * as npm install does; `npm update` re-resolves). Only the version is taken: the twin's
 * `resolved`/`integrity` come from its own packument. Eddy's analysis asks the same question, so a
 * pinned lock preempts a fresh bundle.
 */
function lockedTriggerPin(
  lockfile: Lockfile,
  name: string,
  range: string | null,
  ctx: ResolveContext,
  opts: Pick<InstallOptions, 'overrides' | 'runtimeTier' | 'updateNames'>,
): string | undefined {
  if (ctx.parentOrigin === 'root' && opts.updateNames?.includes(name)) return undefined;
  const recipe = builtinRecipeForRequest(
    name,
    range,
    ctx.parentName,
    opts.overrides,
    undefined,
    opts.runtimeTier,
  );
  if (recipe?.acquisition.kind !== 'registry' || recipe.admission.kind !== 'requested-range')
    return undefined;
  const hit = pinnedEntryForParent(lockfile, name, ctx.parentLockfilePath);
  if (hit === undefined || (hit.entry.name !== undefined && hit.entry.name !== name))
    return undefined;
  return matchesRange(hit.entry.version, range) ? hit.entry.version : undefined;
}

type RegistrySource = ResolutionSource & {
  resolve(
    name: string,
    range: string | null,
    ctx: ResolveContext,
    onSelection?: (selected: Pick<ResolvedPin, 'name' | 'version'>) => void,
    pin?: string,
  ): Promise<ResolvedPin>;
};

/**
 * Live-resolve source: apply overrides, fetch packument (cached),
 * then choose a version. Bare/unconstrained requests prefer `dist-tags.latest`
 * (npm parity); explicit ranges stay semver-only and throw "No matching
 * version" rather than silently falling back to latest. Diamond conflicts are
 * not detected here post-M11; each call picks the best version for its own
 * (name, range) and the walk decides placement.
 */
function createRegistrySource(
  opts: InstallOptions,
  substitutions: SubstitutionReporter,
): RegistrySource {
  const packumentCache = opts.packumentCache ?? new Map<string, Packument>();
  const PACKUMENT_CONCURRENCY = 8;
  const packumentSem = new Semaphore(PACKUMENT_CONCURRENCY);
  const inFlightPackuments = new Map<string, Promise<Packument>>();
  // Mixed installs may consult metadata at any uncovered edge; retained entries
  // can still seed integrity for matching registry pins.
  let existingLockfile: Lockfile | null = null;
  const ensureLockfileLoaded = async (): Promise<Lockfile | null> => {
    if (existingLockfile) return existingLockfile;
    existingLockfile = await readExistingLockfile(opts.vfs, opts.cwd);
    return existingLockfile;
  };

  const loadPackument = (name: string): Promise<Packument> => {
    const cached = packumentCache.get(name);
    if (cached) return Promise.resolve(cached);
    let pending = inFlightPackuments.get(name);
    if (!pending) {
      pending = packumentSem
        .run(async () => {
          if (opts.registry === undefined)
            throw new NotImplementedError(
              'npm-client.registry.packument',
              `registry unavailable for ${name}; required packument is not cached`,
            );
          const packument = await opts.registry.getPackument(
            name,
            opts.signal === undefined ? {} : { signal: opts.signal },
          );
          packumentCache.set(name, packument);
          return packument;
        })
        .finally(() => {
          inFlightPackuments.delete(name);
        });
      void pending.catch(() => undefined);
      inFlightPackuments.set(name, pending);
    }
    return pending;
  };

  return {
    prefetch(name, range, ctx): void {
      // Advisory warm-up only — admission throws belong to resolve's boundary.
      try {
        const recipe = builtinRecipeForRequest(
          name,
          range,
          ctx.parentName,
          opts.overrides,
          undefined,
          opts.runtimeTier,
        );
        if (recipe?.acquisition.kind === 'synthetic') return;
        const { effectiveName } = resolveEffectivePackageRequest(
          name,
          range,
          ctx.parentName,
          opts.overrides,
          opts.runtimeTier,
        );
        void loadPackument(effectiveName);
      } catch {
        /* resolve re-raises in the correct error-order slot */
      }
    },

    async resolve(name, range, ctx, onSelection?, pin?: string): Promise<ResolvedPin> {
      const recipe = builtinRecipeForRequest(
        name,
        range,
        ctx.parentName,
        opts.overrides,
        undefined,
        opts.runtimeTier,
      );
      const synthetic = recipe?.acquisition.kind === 'synthetic' ? recipe : null;
      if (synthetic) {
        const manifest = syntheticManifest(synthetic);
        onSelection?.({
          name: synthetic.materialization.name,
          version: synthetic.materialization.version,
        });
        substitutions.line(
          `npm: ${name}@${range ?? '*'} materialized from shadow registry (${synthetic.id})`,
        );
        return {
          origin: 'metadata',
          name: synthetic.materialization.name,
          version: synthetic.materialization.version,
          resolved: syntheticResolvedIdentity(synthetic),
          dependencies: manifest.dependencies,
          bin: manifest.bin,
          peerDependencies: manifest.peerDependencies,
          optionalDependencies: manifest.optionalDependencies,
          shadow: {
            recipe: synthetic,
            trigger: {
              name,
              requestedRange: range,
              version: synthetic.trigger.version,
            },
            acquisition: { kind: 'synthetic' },
          },
        };
      }
      const {
        override,
        effectiveName,
        effectiveRange,
        installName = effectiveName,
      } = resolveEffectivePackageRequest(
        name,
        range,
        ctx.parentName,
        opts.overrides,
        opts.runtimeTier,
      );

      const packument = await loadPackument(effectiveName);
      const versions = Object.keys(packument.versions);
      const latestTag = rangeIsUnconstrained(effectiveRange)
        ? packument['dist-tags']?.latest
        : undefined;
      if (pin !== undefined && !packument.versions[pin])
        throw new NotImplementedError(
          recipe?.admission.unsupportedFeature ?? `${name}.version`,
          `${name}@${pin} is pinned by package-lock.json; its twin ${effectiveName}@${pin} is not published`,
        );
      const pick = pin ?? latestTag ?? pickBestVersion(versions, effectiveRange);
      if (!pick) {
        // npm resolves a dist-tag and its lock replays that pin offline (Arborist dep-valid `tag`);
        // rifty's replay rechecks the spec as a range, so the tag stays a loud ceiling.
        // TODO(backlog: npm-client/dist-tag-dependency-spec-replay)
        if (effectiveRange && packument['dist-tags']?.[effectiveRange])
          throw new NotImplementedError(
            'npm-client.dependency-spec.dist-tag',
            `${effectiveName}@${effectiveRange}`,
          );
        throw new Error(`No matching version for ${effectiveName}@${effectiveRange ?? '*'}`);
      }

      const manifest = packument.versions[pick];
      if (!manifest) {
        throw new Error(`Packument missing version manifest ${effectiveName}@${pick}`);
      }
      // Selection precedes native/lifecycle/shadow admission; a skipped optional
      // still has this version, even if resolve cannot return an admitted pin.
      onSelection?.({ name: effectiveName, version: pick });
      const shadowRecipe = registryRecipeForResolution(recipe, effectiveName, pick);
      const shadowProjection = shadowRecipe
        ? assertRegistryShadowProjection(shadowRecipe, manifest)
        : undefined;

      // ADR-0188: baked redirects are never silent — user-visible provenance.
      if (override && override.source === 'baked' && override.name !== name) {
        substitutions.redirect(name, range, effectiveName, pick);
      }

      // ADR-0051. A shadow override already redirected to a trusted pure-JS
      // target, so only gate the un-substituted resolution. A required native
      // aborts; an optional one is caught + warned by `walkAndPin` (so esbuild's
      // `@esbuild/*` optionals skip and Vite still installs).
      if (!override) assertNativeSupported(effectiveName, pick, manifest);
      // npm does not run dependency `prepare` for registry tarball installs;
      // it is a prepack/git/local-root lifecycle, not a registry install hook.
      if (opts.ignoreScripts !== true)
        assertNoPackageInstallScripts(manifest.scripts, `${effectiveName}@${pick}`);

      // Prefer the manifest's integrity; fall back to the lockfile entry's so a
      // partial re-resolve still serves unchanged transitive deps from cache.
      // Neither present → `fetchAndUnpackToCache` computes it from the bytes.
      let expectedIntegrity = manifestIntegrity(manifest, effectiveName);
      if (!expectedIntegrity) {
        const lf = await ensureLockfileLoaded();
        const pinned = lf?.packages[`node_modules/${installName}`];
        if (
          pinned &&
          (pinned.name ?? installName) === effectiveName &&
          pinned.version === pick &&
          pinned.integrity
        ) {
          expectedIntegrity = pinned.integrity;
        }
      }

      return {
        origin: 'metadata',
        name: installName,
        ...(installName === effectiveName ? {} : { registryName: effectiveName }),
        version: pick,
        resolved: manifest.dist.tarball,
        integrity: expectedIntegrity,
        dependencies:
          shadowProjection === undefined
            ? requiredDependencyEdges(manifest.dependencies, manifest.optionalDependencies)
            : { ...shadowProjection.dependencies },
        // At another package's name a substitute brings no launchers: bcrypt has none, bcryptjs does.
        bin:
          override?.source === 'baked' && installName !== effectiveName ? undefined : manifest.bin,
        peerDependencies:
          shadowProjection === undefined
            ? manifest.peerDependencies
            : { ...shadowProjection.peerDependencies },
        optionalDependencies:
          shadowProjection === undefined
            ? (manifest.optionalDependencies ?? {})
            : { ...shadowProjection.optionalDependencies },
        ...(hasInstallScript(manifest.scripts) ? { hasInstallScript: true as const } : {}),
        ...(manifest.cpu === undefined ? {} : { cpu: manifest.cpu }),
        ...(manifest.os === undefined ? {} : { os: manifest.os }),
        ...(shadowRecipe
          ? {
              shadow: {
                recipe: shadowRecipe,
                ...(shadowProjection ? { projection: shadowProjection } : {}),
                trigger: {
                  name,
                  requestedRange: range,
                  version: shadowRecipe.trigger.version,
                },
                acquisition: {
                  kind: 'registry' as const,
                  name: effectiveName,
                  version: pick,
                  resolved: manifest.dist.tarball,
                  integrity: expectedIntegrity,
                },
              },
            }
          : {}),
      };
    },
  };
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
    const latest = rangeIsUnconstrained(range) ? packument?.['dist-tags']?.latest : undefined;
    const version = latest ?? pickBestVersion(Object.keys(packument?.versions ?? {}), range);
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
  coveredPaths: ReadonlySet<string>,
  opts: InstallOptions & Required<Pick<InstallOptions, 'packumentCache'>>,
): Promise<void> {
  const signal = opts.signal === undefined ? {} : { signal: opts.signal };
  for (const { trigger, materialization } of plan.substitutions) {
    const { installPath, version } = materialization;
    if (coveredPaths.has(installPath) || lockfile.packages[installPath]?.version === version)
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

/**
 * npm metadata's SHA-1 shasum is an acquisition proof when SRI is absent. pacote
 * (`registry.js`) selects `dist.integrity ? … : dist.shasum ? … : null` by truthiness:
 * an empty/null SRI never disarms a declared shasum, an empty shasum declares nothing.
 */
function manifestIntegrity(manifest: VersionManifest, name: string): string | undefined {
  if (manifest.dist.integrity) return manifest.dist.integrity;
  const shasum = manifest.dist.shasum;
  if (!shasum) return undefined;
  if (typeof shasum !== 'string' || !/^[a-f\d]{40}$/i.test(shasum)) {
    throw new TypeError(`Invalid SHA-1 shasum for ${name}@${manifest.version}`);
  }
  const bytes = Uint8Array.from(shasum.match(/../g)!, (pair) => Number.parseInt(pair, 16));
  return `sha1-${btoa(String.fromCharCode(...bytes))}`;
}
