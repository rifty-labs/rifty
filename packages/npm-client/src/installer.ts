/**
 * Top-level installer: resolve a name+range, walk transitive deps, fetch
 * tarballs, unpack into the VFS.
 *
 * Placement (ADR-0042): first-wins-flat + nest-on-conflict. A package lives at
 * `node_modules/<name>` when it wins the hoisted slot, else at
 * `<parentInstallPath>/node_modules/<name>`. The walk nests conflicts instead
 * of aborting (`EVERSIONCONFLICT` is dead).
 *
 * ADR-0023: subsequent invocations replay the existing `package-lock.json` and
 * skip network calls when the pin still satisfies the range. Tarballs are
 * cached at `/.rifty/tarball-cache/` so an absent lockfile won't re-download
 * once the cache is warm. The fast path also handles nested entries — see
 * `createLockfileSource` / `pinnedEntryForParent`.
 *
 * Pipeline (D-F unification): lockfile replay and live resolution share one
 * traversal driver (`walkAndPin`, installer-walk.ts) and compose per edge
 * (installer-sources.ts):
 *
 *   - `createLockfileSource` — replays pins from a v3 lockfile entry,
 *     parent-aware walk-up for nested copies.
 *   - `createRegistrySource` — packument fetch + `pickPackumentVersion`,
 *     applies overrides per node.
 *
 * Covered edges replay exact pins; a missing root/policy frontier resolves from
 * metadata without discarding compatible retained subgraphs. `pinToPackage`
 * (installer-pin-package.ts) is the shared materialization seam. This module keeps
 * only the `install` overloads and their orchestration.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { existingLockfilePreemptsEddy, tryEddyFastPath } from './eddy-fast-path.ts';
import type { EddyPrefetchHandle } from './eddy-prefetch.ts';
import type { FetchAndUnpackCtx } from './fetch-and-unpack.ts';
import {
  type InstallScriptEvent,
  type InstallScriptHost,
  type InstallScriptPackage,
  runInstallScripts,
  scriptedPackages,
} from './install-scripts.ts';
import { removeReplacedPackages } from './installed-tree-cleanup.ts';
import {
  dropTreeRecord,
  finishedPackages,
  readTreeRecord,
  restoreTreeRecord,
  writeTreeRecord,
} from './installed-tree-record.ts';
import { type TreeUndo, treeUndo } from './installed-tree-undo.ts';
import {
  installPackageBinSources,
  packageLinkTargets,
  settlePackageBins,
} from './installer-bin-claims.ts';
import { readExistingLockfile, writeLockfileIfChanged } from './installer-lockfile-reader.ts';
import {
  assertLockfileReplayCoverage,
  expandReplaySkipClosure,
  lockfileRootMatchesRequest,
  preserveSkippedLockfileEntries,
} from './installer-lockfile-replay.ts';
import { hasEffectiveTopLevelNameCollision, warnUnsatisfiedPeers } from './installer-peers.ts';
import { normalizeInstallArgs } from './installer-request.ts';
import { chooseSource, resolveSubstitutedVersions } from './installer-sources.ts';
import { type WalkAndPinResult, walkAndPin } from './installer-walk.ts';
import { assertDirectShadowRecipeAdmissions } from './internal/shadow/admission.ts';
import { recordShadowSubstitutionPlanForInstallResult } from './internal/shadow/install-result.ts';
import {
  materializeRegistryShadowSubstitutions,
  planShadowSubstitutionsFromLockfile,
  planTrustedAppliedShadowSubstitutions,
} from './internal/shadow/planner.ts';
import {
  createSubstitutionReporter,
  eddyShadowReplayCacheMiss,
  pinnedShadowSubstitutions,
} from './internal/shadow/substitution.ts';
import {
  type Lockfile,
  type NormalizedResolvedPackage,
  buildPreparedInstallLockfile,
  linkInstallPackageBins,
  linkInstallPackageFiles,
  packageBinPath,
  preflightPackageInstallPaths,
} from './linker.ts';
import type { OverrideMap } from './overrides.ts';
import type { Packument, RegistryClient } from './registry.ts';
import { applyInternalsShims, assertShimCompanions } from './shadow-shims.ts';
import { type TarballCache, VfsTarballCache } from './tarball-cache.ts';
import { throwIfAborted } from './utils/abort-signal.ts';

// Parity-2 forwarding re-export: `packageLinkTargets` stays reachable through
// the installer module and absent from the package root (src/index.ts).
export { packageLinkTargets } from './installer-bin-claims.ts';

/**
 * Minimal packument-cache surface (`Map` satisfies it structurally). Widened
 * from `Map<string, Packument>` (ADR-0194) so callers can inject policy-aware
 * caches — e.g. eddy's process-wide TTL cache — without a Map subclass.
 */
export interface PackumentCacheLike {
  get(name: string): Packument | undefined;
  set(name: string, packument: Packument): void;
}

export interface InstallOptions {
  /** Host-selected execution tier; omitted retains the no-COI legacy policy. */
  runtimeTier?: 'coi' | 'no-coi';
  vfs: Vfs;
  cwd: string;
  /** Absent capability permits local replay; required network misses fail (ADR-0398). */
  registry?: RegistryClient;
  /** Caller-owned lifecycle cancellation, forwarded through every network wait. */
  signal?: AbortSignal;
  /** Named root requests to refresh; omitted keeps ordinary lockfile replay. */
  updateNames?: readonly string[];
  /** npm `--ignore-scripts`: install packages without running their scripts or the project's. */
  ignoreScripts?: boolean;
  /** Runs the packages' install scripts; the caller runs the project's own. Absent: a package or
   * a project with some is refused by name. */
  scripts?: InstallScriptHost;
  /**
   * `npm uninstall`: the names that left package.json, and `node_modules` with it unless another
   * package needs them. The project's scripts do not run, and no resolver re-picks what stays.
   */
  uninstall?: readonly string[];
  overrides?: OverrideMap;
  /** Cache of already-loaded packuments (lets multiple installs share). */
  packumentCache?: PackumentCacheLike;
  /**
   * Tarball cache (ADR-0023). Defaults to a {@link VfsTarballCache} at
   * `/.rifty/tarball-cache/` inside `opts.vfs`. Pass an explicit instance to
   * disable caching (e.g. `{ get: async () => null, put: async () => '' }`).
   */
  tarballCache?: TarballCache;
  /**
   * Per-package progress hook (ADR-0134). Fires once per unique (name,
   * version) when its tarball resolves (cache or network), on both the
   * lockfile fast path and live resolve; failed fetches (incl. skipped
   * optionals) never fire. Order is fetch-completion order, not dependency
   * order. A throw is caught + warned — a progress sink must not abort an
   * install.
   */
  onPackage?: (event: InstallProgressEvent) => void;
  /**
   * Host-owned all-or-nothing namespace policy. Called once with every package
   * root and file target after every tarball is parsed, before link creates its
   * first directory. Rifty uses this for non-transferable authority metadata
   * (ADR-0261); standalone clients may omit it.
   */
  assertPortablePaths?: (paths: readonly string[]) => void;
  /**
   * Called once when every package is resolved, fetched and checked, right before the first
   * write to the tree: a host that replaces `node_modules` clears it here, so an install that
   * cannot complete leaves the old tree (ADR-0635).
   */
  beforeLink?: () => void;
  /** `beforeLink` clears `node_modules`: a shared command goes where a clean install puts it. */
  replacesTree?: boolean;
  /** Storage has the whole tree of the install before: a session that did not make it may take its
   * record (`node_modules/.package-lock.json`) for what is there. */
  keptTree?: boolean;
  /**
   * Opt-in eddy fast path (ADR-0182). When set, and no covering lockfile
   * already gives the zero-network fast path, the client POSTs the dep-set to
   * this resolver, verifies the returned `EddyBundleV1` (bytes vs the bundle's
   * integrity — non-disableable, mirror-grade trust), pre-seeds the tarball
   * cache + writes the lockfile, then the existing lockfile fast path installs
   * with zero packument network. Default OFF; the URL comes only from explicit
   * env-config (D-004), never a baked default. ANY failure → standard verifying
   * install (warn, never throw-because-fast-path-down). See `InstallResult.source`.
   */
  resolverUrl?: string;
  /**
   * Forwarded to the resolver: `'online'` forces a fresh server-side recompute
   * (npm `--prefer-online` analogue) — it also BYPASSES the pinned
   * GET/prefetch attempts client-side (those serve a content-addressed cached
   * closure, the opposite of online); `'cached'` (default) uses eddy's bounded
   * resolution cache (`--prefer-offline` analogue). Inert without `resolverUrl`.
   */
  prefer?: 'cached' | 'online';
  /**
   * Substitution-provenance sink (ADR-0188). One complete line per
   * shadow-registry substitution — catalog materializations (`npm:
   * esbuild@^0.28.0 materialized from shadow registry (...)`), retained baked
   * redirects, and internals-shim applications — on fresh install AND
   * lockfile replay. User `overrides` do not report (the user authored those).
   * Default: `console.warn` — a substitution is never silent.
   */
  onSubstitution?: (line: string) => void;
  /**
   * Pinned closure hash: try the cacheable `GET <base>/bundle/<hash>` first
   * (browser-HTTP-cache/CDN friendly, preflight-free); ANY failure — miss,
   * network, verification — falls through to the POST resolve. The returned
   * bundle passes the same non-disableable gates as a POSTed one, so a stale
   * pin degrades to POST, never to a wrong install. Ignored under
   * `prefer: 'online'` (a pin serves a cached closure). Inert without
   * `resolverUrl`.
   */
  resolverClosureHash?: string;
  /**
   * Base URL for the pinned bundle GET (defaults to `resolverUrl`). Lets a
   * CDN host serve GET-by-hash while the POST resolve stays on the origin —
   * Yandex CDN (and most edges) won't proxy POST, so the two bases can
   * differ (ADR-0195). Inert without `resolverClosureHash`.
   */
  resolverBundleBaseUrl?: string;
  /**
   * A bundle prefetch started earlier (`startEddyPrefetch`) so the round-trip
   * overlaps boot work. Consumed at most once, and ONLY when its canonical
   * request matches this install's — a prefetch for stale deps is ignored,
   * never trusted. Inert without `resolverUrl`.
   */
  resolverPrefetch?: EddyPrefetchHandle;
  /**
   * No-progress bound (ms) on the eddy attempts (default
   * `DEFAULT_BUNDLE_STALL_MS`, eddy-bundle-stream.ts), covering BOTH phases:
   * the header wait (a fetch whose connection/headers hang) and the direct
   * GET/POST bundle streams (a resolver that stalls mid-body). Either makes
   * the attempt FAIL (→ next attempt / standard install) instead of parking
   * the install forever. The prefetch path carries its own bound
   * (`StartEddyPrefetchOptions.stallTimeoutMs`). Inert without `resolverUrl`.
   */
  resolverStallTimeoutMs?: number;
}

/** Payload for {@link InstallOptions.onPackage}. */
export interface InstallProgressEvent {
  readonly name: string;
  readonly version: string;
  /**
   * True when bytes came from the local tarball cache. Lossy: cached bytes may
   * have been seeded by Eddy, so use `InstallResult.provenance` for transport.
   */
  readonly cacheHit: boolean;
}

export type InstallResolution = 'lockfile' | 'metadata';
export type PackageTransport = 'cache' | 'eddy' | 'registry' | 'shadow-registry';

export interface InstallPackageProvenance {
  readonly name: string;
  readonly version: string;
  readonly transport: PackageTransport;
}

export interface InstallAcquisitionProvenance {
  readonly resolution: InstallResolution;
  readonly packages: readonly InstallPackageProvenance[];
  readonly eddyFallback?: { readonly reason: string };
}

export interface InstallResult {
  packages: NormalizedResolvedPackage[];
  lockfile: Lockfile;
  /** Skipped root optionals: selected metadata, or null when resolution failed. */
  skippedOptionalDependencies?: Readonly<
    Record<string, { readonly name: string; readonly version: string } | null>
  >;
  /** Named requests a baked substitute stands in for: the requested package's own version, which
   * npm saves. */
  substitutedVersions?: Readonly<Record<string, string>>;
  /** Packages of the tree with install scripts, in the order they run. With `scripts` only. */
  installScripts?: readonly InstallScriptPackage[];
  /** Retained for shape compat; always empty since M11 nests conflicts (ADR-0042). */
  conflicts: { name: string; firstVersion: string; secondVersion: string }[];
  /** Exact acquisition facts; ADR-0258. Never infer these from `source`. */
  provenance: InstallAcquisitionProvenance;
  /**
   * Which path produced this install (ADR-0182 provenance). `'eddy'` when the
   * opt-in fast path seeded the cache + lockfile; `'standard'` otherwise
   * (resolver off, or it declined/failed and the verifying install ran).
   * Always set by {@link install}; optional only so pre-ADR-0182 result literals
   * (test fakes) stay valid — read it as `result.source ?? 'standard'`.
   */
  source?: 'eddy' | 'standard';
  /**
   * The adopted bundle's `manifest.asOf.closureHash`, exposed only when it is
   * safe to persist as a learned pin: a content-addressed GET/prefetch, or a
   * POST whose server proved the immutable store is durable.
   */
  closureHash?: string;
  /**
   * The adopted bundle's `manifest.asOf.resolvedAt` (ISO-8601, validated —
   * a malformed stamp is dropped, never surfaced raw) — when eddy resolved
   * this closure. Feeds the stale-pin honesty line (`as-of <resolvedAt>`),
   * which must report the SERVED resolution's age, not the pin file's.
   */
  resolvedAt?: string;
  /**
   * The REQUEST KIND that served the adopted bundle — a prefetch counts as
   * its underlying request: `'get'` is a CACHE serve of a content-addressed
   * closure (pinned GET or pinned prefetch); `'post'` is a SERVER-VOUCHED
   * resolution (direct POST or unpinned prefetch) — the server answered this
   * request now, though its answer may itself come from eddy's mutable tier
   * (≤ `EDDY_TTL_SECONDS`); only `prefer:'online'` guarantees a fresh
   * recompute. The playground's pin policy hangs off this — only a POST
   * re-vouches a resolution's age (savedAt), and only a cache serve of a
   * stale pin owes the `as-of` honesty line. Hash equality alone cannot
   * distinguish the two: a pinned-GET miss whose POST fallback lands the
   * SAME closure is a server-vouched resolution, not a cache hit.
   */
  resolvedVia?: 'get' | 'post';
}

export async function install(opts: InstallOptions): Promise<InstallResult>;
export async function install(
  rootName: string,
  rootVersion: string,
  opts: InstallOptions,
): Promise<InstallResult>;
export async function install(
  rootName: string,
  rootVersion: string,
  dependencies: Record<string, string>,
  opts: InstallOptions,
): Promise<InstallResult>;
export async function install(
  rootNameOrOpts: string | InstallOptions,
  rootVersion?: string,
  dependenciesOrOpts?: Record<string, string> | InstallOptions,
  maybeOpts?: InstallOptions,
): Promise<InstallResult> {
  const request = await normalizeInstallArgs(
    rootNameOrOpts,
    rootVersion,
    dependenciesOrOpts,
    maybeOpts,
  );
  const {
    rootName,
    rootVersion: normalizedRootVersion,
    dependencies,
    optionalDependencies,
    rootLockfileDependencyMaps,
    opts,
  } = request;
  throwIfAborted(opts.signal);
  assertDirectShadowRecipeAdmissions(
    dependencies,
    optionalDependencies,
    rootName,
    opts.overrides,
    opts.runtimeTier,
  );
  const tarballCache: TarballCache = opts.tarballCache ?? new VfsTarballCache(opts.vfs);
  const fetchCtx: FetchAndUnpackCtx = {
    cache: tarballCache,
    getTarball: (url) => {
      if (opts.registry === undefined)
        throw new NotImplementedError(
          'npm-client.registry.tarball',
          'registry unavailable; required tarball is not cached',
        );
      return opts.registry.getTarball(
        url,
        opts.signal === undefined ? {} : { signal: opts.signal },
      );
    },
    ...(opts.registry === undefined ? { registryUnavailable: true as const } : {}),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  };
  const substitutions = createSubstitutionReporter(
    opts.onSubstitution ?? ((line) => console.warn(line)),
  );
  const directEffectiveNameCollision = hasEffectiveTopLevelNameCollision(
    dependencies,
    optionalDependencies,
    rootName,
    opts.overrides,
    opts.runtimeTier,
  );

  const priorLockfile = await readExistingLockfile(opts.vfs, opts.cwd);
  // Decode once at lockfile ingress; frozen owner-internal consumers receive
  // this plan rather than reparsing the same clone at every dependency edge.
  const priorShadowPlan = priorLockfile ? planShadowSubstitutionsFromLockfile(priorLockfile) : null;
  let existingLockfile = priorLockfile;
  let existingShadowPlan = priorShadowPlan;

  // ADR-0182 opt-in fast path: when a resolver is configured AND no covering
  // lockfile already gives the zero-network fast path, fetch + verify eddy's
  // bundle, seed the cache, and STAGE its lockfile in memory so the existing
  // fast path below runs with zero packument network. Nothing is committed to
  // disk here: the on-disk lockfile is written ONLY at the end of a successful
  // install (after link + shims, same as the standard path) — a failure at any
  // later point leaves the user's pre-existing lockfile untouched instead of
  // clobbering it with the resolver's root metadata.
  let source: 'eddy' | 'standard' = 'standard';
  let eddyClosureHash: string | undefined;
  let eddyResolvedAt: string | undefined;
  let eddyResolvedVia: 'get' | 'post' | undefined;
  let eddyFallbackReason: string | undefined;
  let eddyFallbackCause: Error | undefined;
  if (
    opts.resolverUrl &&
    opts.uninstall === undefined &&
    !(priorLockfile && opts.updateNames?.length) &&
    !directEffectiveNameCollision &&
    !existingLockfilePreemptsEddy(
      existingLockfile,
      existingShadowPlan,
      dependencies,
      optionalDependencies,
      rootName,
      opts,
    )
  ) {
    const staged = await tryEddyFastPath(
      opts,
      rootName,
      dependencies,
      optionalDependencies,
      tarballCache,
    );
    if (staged.kind === 'adopted') {
      source = 'eddy';
      eddyClosureHash = staged.closureHash;
      eddyResolvedAt = staged.resolvedAt;
      eddyResolvedVia = staged.resolvedVia;
      existingLockfile = staged.lockfile;
      existingShadowPlan = staged.shadowPlan;
    } else {
      eddyFallbackReason = staged.reason;
      eddyFallbackCause = staged.cause;
    }
  }

  const plan = chooseSource(
    existingLockfile,
    existingShadowPlan,
    dependencies,
    optionalDependencies,
    source === 'eddy' ? { ...opts, updateNames: undefined } : opts,
    substitutions,
  );

  const cacheHits = new Map<string, boolean>();
  let resolved: WalkAndPinResult;
  try {
    resolved = await walkAndPin(
      plan.source,
      plan.dependencies,
      plan.optionalDependencies,
      rootName,
      fetchCtx,
      (event) => {
        cacheHits.set(`${event.name}@${event.version}`, event.cacheHit);
        opts.onPackage?.(event);
      },
    );
  } catch (error) {
    throwIfAborted(opts.signal);
    if (source === 'eddy') throw eddyShadowReplayCacheMiss(error) ?? error;
    if (eddyFallbackReason !== undefined) {
      const registryError = error instanceof Error ? error : new Error(String(error));
      throw new AggregateError(
        [
          eddyFallbackCause ?? new Error(`Eddy acquisition failed: ${eddyFallbackReason}`),
          registryError,
        ],
        `npm install failed after Eddy fallback: ${registryError.message}`,
      );
    }
    throw error;
  }
  const substitutedVersions = await resolveSubstitutedVersions(
    { ...dependencies, ...optionalDependencies },
    rootName,
    opts,
  );
  throwIfAborted(opts.signal);
  // A removal drops what the lock holds and nothing needs, also when no name was in package.json.
  const fullLockfileReplay =
    opts.uninstall === undefined &&
    existingLockfile !== null &&
    plan.resolution() === 'lockfile' &&
    lockfileRootMatchesRequest(existingLockfile, rootLockfileDependencyMaps);
  const packages = [...resolved.packages.values()];
  const provenancePackages: InstallPackageProvenance[] = [];
  const seenProvenance = new Set<string>();
  for (const pkg of packages) {
    const key = `${pkg.name}@${pkg.version}`;
    if (seenProvenance.has(key)) continue;
    seenProvenance.add(key);
    const shadow = pinnedShadowSubstitutions.get(pkg)?.substitution;
    const cacheHit = cacheHits.get(key);
    if (cacheHit === undefined && shadow?.acquisition.kind !== 'synthetic') {
      throw new Error(`install provenance missing fetch result for ${key}`);
    }
    provenancePackages.push({
      name: pkg.name,
      version: pkg.version,
      transport:
        shadow?.acquisition.kind === 'synthetic'
          ? 'shadow-registry'
          : cacheHit
            ? source === 'eddy'
              ? 'eddy'
              : 'cache'
            : 'registry',
    });
  }

  // Runs on both paths (D-F): lockfile entries carry `peerDependencies`, so
  // warn output is identical whichever path the install took.
  const shadowPlan = planTrustedAppliedShadowSubstitutions(
    packages.flatMap((pkg) => {
      const substitution = pinnedShadowSubstitutions.get(pkg)?.substitution;
      return substitution === undefined ? [] : [substitution];
    }),
  );
  const embeddedSources = packages.flatMap((pkg) => {
    const source = pinnedShadowSubstitutions.get(pkg)?.embeddedSource;
    return source === undefined ? [] : [source];
  });
  warnUnsatisfiedPeers(packages);
  const preparedPackages = preflightPackageInstallPaths(packages);
  opts.assertPortablePaths?.(packageLinkTargets(opts.cwd, preparedPackages));
  const shimTargets = packages.filter((pkg) => !pinnedShadowSubstitutions.has(pkg));
  assertShimCompanions(
    shimTargets,
    (companion, version) =>
      plan.resolution() !== 'lockfile' ||
      Object.entries(existingLockfile?.packages ?? {}).some(
        ([path, entry]) => path.endsWith(`node_modules/${companion}`) && entry.version === version,
      ),
  );
  const currentBinSources = installPackageBinSources(
    preparedPackages,
    shadowPlan,
    resolved.companionOnlyBinInstallPaths,
  );
  // Refuses BEFORE any mutation/linking/lock rewrite.
  if (fullLockfileReplay) {
    expandReplaySkipClosure(existingLockfile!, resolved.replayAccounting);
    assertLockfileReplayCoverage(
      existingLockfile!,
      resolved.replayAccounting.reachedLockfilePaths,
      resolved.replayAccounting.skippedLockfilePaths,
      existingShadowPlan!,
    );
  }
  const lockfile = buildPreparedInstallLockfile(
    rootName,
    normalizedRootVersion,
    preparedPackages,
    shadowPlan,
    embeddedSources,
    rootLockfileDependencyMaps,
  );
  if (fullLockfileReplay) {
    preserveSkippedLockfileEntries(
      lockfile,
      existingLockfile!,
      resolved.replayAccounting.skippedLockfilePaths,
    );
  }
  const { notFetched } = resolved;
  if (opts.uninstall !== undefined && notFetched !== undefined) {
    const { name, error } = notFetched;
    const reason = error instanceof Error ? error.message : String(error);
    throw Object.assign(
      new Error(
        `optional package ${name} could not be fetched (${reason}), so it is not known what else is still needed. Nothing was changed. Try again when it can be fetched, or remove what asks for it too.`,
      ),
      { code: 'EOPTIONALNOTFETCHED' as const, packageName: name },
    );
  }
  const bins = await settlePackageBins(
    opts.replacesTree ? null : opts.vfs,
    opts.cwd,
    currentBinSources,
    opts.replacesTree ? null : priorLockfile,
    lockfile,
    notFetched !== undefined,
  );
  throwIfAborted(opts.signal);
  opts.beforeLink?.();
  const { scripts } = opts;
  const scripted = scripts
    ? scriptedPackages(
        preparedPackages.filter((entry) => !pinnedShadowSubstitutions.has(entry.package)),
      )
    : [];
  const record = await readTreeRecord(opts.vfs, opts.cwd, opts.keptTree === true);
  const { finished, anew } = await finishedPackages(
    opts.vfs,
    opts.cwd,
    record,
    preparedPackages.filter((entry) => !pinnedShadowSubstitutions.has(entry.package)),
    lockfile,
    bins.links,
  );
  const toRun =
    opts.ignoreScripts === true
      ? []
      : scripted.filter((pkg) => !finished.has(pkg.owner) && !scripts!.denies?.(pkg));
  // As in npm, an unchanged package stays as scripts and patches left it.
  const toLink = preparedPackages.filter(({ relativePath }) => !finished.has(relativePath));
  const removed = new Set<string>();
  let changes: TreeUndo | undefined;
  const checkpoint = () => throwIfAborted(opts.signal);
  try {
    await dropTreeRecord(opts.vfs, opts.cwd);
    if (toRun.length > 0) changes = await treeUndo(opts.vfs, opts.cwd, scripts!, toLink);
    // `beforeLink` has replaced the whole tree. And what a package that did not come needs, or
    // where its installed copy is, is not known: npm keeps those, so nothing goes in that run.
    if (!opts.replacesTree && notFetched === undefined)
      await removeReplacedPackages(
        opts.vfs,
        opts.cwd,
        // Without a lock only the names tell what the user removed.
        {
          ...Object.fromEntries((opts.uninstall ?? []).map((name) => [`node_modules/${name}`, {}])),
          ...priorLockfile?.packages,
        },
        lockfile,
        preparedPackages,
        shadowPlan,
        anew,
        bins.links
          .filter(({ nodeModulesDir, owner }) => finished.has(`${nodeModulesDir}/${owner}`))
          .map(packageBinPath),
        checkpoint,
        changes?.discard ?? (scripts && ((path) => scripts.remove(joinPath(opts.cwd, path)))),
      );
    await linkInstallPackageFiles(opts.vfs, opts.cwd, toLink, checkpoint);
    await materializeRegistryShadowSubstitutions(
      opts.vfs,
      opts.cwd,
      shadowPlan,
      substitutions.line,
      checkpoint,
    );
    const isThere = (path: string) => !removed.has(path);
    const linkBins = async () => {
      const claims = bins.links.filter(({ nodeModulesDir, owner }) =>
        isThere(`${nodeModulesDir}/${owner}`),
      );
      for (const claim of claims) await changes?.vacate(packageBinPath(claim));
      await linkInstallPackageBins(opts.vfs, opts.cwd, claims, checkpoint);
      // ADR-0188: install-time internals shims into the actual installed dirs —
      // AFTER package files, aliases, and bins. Both paths (+ eddy).
      await applyInternalsShims(
        opts.vfs,
        opts.cwd,
        preparedPackages.flatMap(({ package: pkg, relativePath }) =>
          pinnedShadowSubstitutions.has(pkg) || !isThere(relativePath) ? [] : [pkg],
        ),
        substitutions.line,
        checkpoint,
      );
    };
    if (toRun.length === 0) await linkBins();
    else {
      const run = (event: InstallScriptEvent) =>
        runInstallScripts(event, toRun, {
          ...{ cwd: opts.cwd, lockfile, host: scripts!, removed },
          checkpoint,
        });
      const work = async () => {
        await run('preinstall');
        await linkBins();
        await run('install');
        await run('postinstall');
      };
      await (scripts!.during ? scripts!.during(shadowPlan, work) : work());
      for (const { nodeModulesDir, owner, command } of bins.links)
        if (!isThere(`${nodeModulesDir}/${owner}`))
          await opts.vfs.rm(joinPath(opts.cwd, nodeModulesDir, '.bin', command), { force: true });
    }
    // Last: an install that fails above keeps every launcher it found.
    for (const path of bins.removed) {
      checkpoint();
      await (changes?.vacate(path) ?? opts.vfs.rm(joinPath(opts.cwd, path), { force: true }));
    }
    for (const path of removed) await scripts!.remove(joinPath(opts.cwd, path));
  } catch (error) {
    if (changes !== undefined) {
      await changes.undo();
      if (record !== null) await restoreTreeRecord(opts.vfs, opts.cwd, record);
    }
    throwIfAborted(opts.signal);
    throw error;
  }
  throwIfAborted(opts.signal);
  // Diff-before-write preserves user-visible mtime on a no-op install (ADR-0023).
  await writeLockfileIfChanged(opts.vfs, opts.cwd, lockfile);
  await changes?.done();
  const installedPackages = preparedPackages.filter(
    ({ relativePath }) => !removed.has(relativePath),
  );
  if (scripts)
    await writeTreeRecord(
      opts.vfs,
      opts.cwd,
      lockfile,
      new Set(installedPackages.map(({ relativePath }) => relativePath)),
    );
  throwIfAborted(opts.signal);
  substitutions.flush();
  const result: InstallResult = {
    packages: installedPackages.map(({ package: pkg }) => pkg),
    lockfile,
    conflicts: [],
    ...(Object.keys(resolved.skippedOptionalDependencies).length === 0
      ? {}
      : { skippedOptionalDependencies: resolved.skippedOptionalDependencies }),
    ...(Object.keys(substitutedVersions).length === 0 ? {} : { substitutedVersions }),
    ...(scripts ? { installScripts: scripted.filter(({ owner }) => !removed.has(owner)) } : {}),
    provenance: {
      resolution: plan.resolution(),
      packages: provenancePackages,
      ...(eddyFallbackReason === undefined ? {} : { eddyFallback: { reason: eddyFallbackReason } }),
    },
    source,
    ...(eddyClosureHash === undefined ? {} : { closureHash: eddyClosureHash }),
    ...(eddyResolvedAt === undefined ? {} : { resolvedAt: eddyResolvedAt }),
    ...(eddyResolvedVia === undefined ? {} : { resolvedVia: eddyResolvedVia }),
  };
  recordShadowSubstitutionPlanForInstallResult(
    result,
    shadowPlan,
    resolved.companionOnlyBinInstallPaths,
  );
  return result;
}
