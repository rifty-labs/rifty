/**
 * Top-level installer: resolve a name+range, walk transitive deps, fetch
 * tarballs, unpack into the VFS.
 *
 * npm 11's Arborist decides the tree over the project's package.json, lock and `node_modules`
 * (ideal-tree.ts, ADR-0665); install-tree.ts has it place what rifty adds; install-packages.ts
 * downloads. A pin of the lock that still answers its range asks the registry nothing, and its
 * tarball comes from `/.rifty/tarball-cache/` (ADR-0023). Nothing is written before every package
 * is there and checked.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { joinPath, takeTurns } from '@riftydev/vfs/internal';
import { tryEddyFastPath } from './eddy-fast-path.ts';
import type { EddyPrefetchHandle } from './eddy-prefetch.ts';
import type { FetchAndUnpackCtx } from './fetch-and-unpack.ts';
import { assertFrozenLockfile } from './frozen-lockfile.ts';
import type { NpmTreeOptions } from './ideal-tree.ts';
import { createDownloads } from './install-packages.ts';
import {
  type InstallScriptEvent,
  type InstallScriptHost,
  type InstallScriptPackage,
  linkedScripts,
  runInstallScripts,
  scriptedPackages,
} from './install-scripts.ts';
import { membersOf, placedPackages } from './install-tree.ts';
import {
  assertNoLinkBelow,
  lacking,
  removeReplacedPackages,
  treeReader,
  withoutUnlinked,
} from './installed-tree-cleanup.ts';
import {
  absentBuildsOf,
  dropTreeRecord,
  finishedPackages,
  installedEntries,
  isProof,
  parseTreeRecord,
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
import { installScriptRefusal, isForEddy, normalizeInstallArgs } from './installer-request.ts';
import type { ArboristNode } from './internal/arborist/arborist-types.ts';
import { recordShadowSubstitutionPlanForInstallResult } from './internal/shadow/install-result.ts';
import {
  materializeRegistryShadowSubstitutions,
  planTrustedAppliedShadowSubstitutions,
  registryAcquisitionInstallPath,
} from './internal/shadow/planner.ts';
import { recordShadowSubstitutionPlan } from './internal/shadow/runtime-tier.ts';
import { createSubstitutionReporter } from './internal/shadow/substitution.ts';
import {
  type Lockfile,
  type NormalizedResolvedPackage,
  linkBinsWith,
  linkInstallLinks,
  linkInstallPackageFiles,
  packageBinPath,
  preflightPackageInstallPaths,
} from './linker.ts';
import { isOwnPlace } from './lockfile-lookup.ts';
import type { OverrideMap } from './overrides.ts';
import { normalizePackageBin } from './package-bin.ts';
import type { ResolvedProject } from './project-tree.ts';
import type { PackageRegistry, Packument } from './registry.ts';
import { isPatched, reportInternalsShims, shimFilesOf } from './shadow-shims.ts';
import { type TarballCache, VfsTarballCache } from './tarball-cache.ts';
import { treeRemover } from './tree-remover.ts';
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
  registry?: PackageRegistry;
  /** Caller-owned lifecycle cancellation, forwarded through every network wait. */
  signal?: AbortSignal;
  /** Named root requests to refresh; omitted keeps ordinary lockfile replay. */
  updateNames?: readonly string[];
  /** npm `--ignore-scripts`: install packages without running their scripts or the project's. */
  ignoreScripts?: boolean;
  /** npm `--legacy-peer-deps`, `--strict-peer-deps`, `--force`. No resolver is asked: it knows none. */
  npmOptions?: NpmTreeOptions;
  /** Runs the packages' install scripts; the caller runs the project's own. Absent: a package or
   * a project with some is refused by name. */
  scripts?: InstallScriptHost;
  /**
   * `npm uninstall`: the names that left package.json, and `node_modules` with it unless another
   * package needs them. The project's scripts do not run, and no resolver re-picks what stays.
   */
  uninstall?: readonly string[];
  /**
   * `npm ci`: exactly what package-lock.json says, else `EUSAGE` before anything changes.
   * `node_modules` is replaced whole, the lock is not written, Eddy, `updateNames` and `uninstall` play no part.
   */
  frozenLockfile?: boolean;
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
  /** Whether no program runs beside now: the thread is given up less often. Absent: one may. */
  isAlone?: () => boolean;
  /**
   * Called once when every package is resolved, fetched and checked, right before the first
   * write to the tree: a host that replaces `node_modules` clears it here, so an install that
   * cannot complete leaves the old tree (ADR-0635).
   */
  beforeLink?: () => void;
  /** Awaited once the tree stands and its scripts have run, before the lock. A cancel meanwhile is
   * one during the scripts: an install that ran some takes the tree back. */
  beforeLock?: () => Promise<void>;
  /** `beforeLink` clears `node_modules`: a shared command goes where a clean install puts it. */
  replacesTree?: boolean;
  /** Storage has the whole tree of the install before: a session that did not make it may take its
   * record (`node_modules/.package-lock.json`) for what is there. */
  keptTree?: boolean;
  /** `node_modules` is another project's: it says nothing of the versions here. */
  foreignTree?: boolean;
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
  /** npm's own warnings, a line each, without `npm warn`: peers it overrides, unfit engines; and an
   * optional package left out by a {@link KeyNotSentError}. */
  onWarning?: (line: string) => void;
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
  const { dependencies, optionalDependencies, opts } = request;
  throwIfAborted(opts.signal);
  const tarballCache: TarballCache = opts.tarballCache ?? new VfsTarballCache(opts.vfs);
  const fetchCtx: FetchAndUnpackCtx = {
    cache: tarballCache,
    getTarball: (url, packageName) => {
      if (opts.registry === undefined)
        throw new NotImplementedError(
          'npm-client.registry.tarball',
          'registry unavailable; required tarball is not cached',
        );
      const { signal } = opts;
      return opts.registry.getTarball(url, { packageName, ...(signal && { signal }) });
    },
    ...(opts.registry === undefined ? { registryUnavailable: true as const } : {}),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  };
  const substitutions = createSubstitutionReporter(
    opts.onSubstitution ?? ((line) => console.warn(line)),
  );
  const { openProject } = await import('./project-tree.ts');
  const project = openProject(request);
  const isFrozen = opts.frozenLockfile === true;
  const priorLockfile = await readExistingLockfile(opts.vfs, opts.cwd);
  if (isFrozen) await assertFrozenLockfile(opts.vfs, opts.cwd, priorLockfile);
  let existingLockfile = priorLockfile;

  // ADR-0182 opt-in fast path: when a resolver is configured AND no covering
  // lockfile already gives the zero-network fast path, fetch + verify eddy's
  // bundle, seed the cache, and STAGE its lockfile in memory so the tree below
  // is resolved with zero packument network. Nothing is committed to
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
    opts.npmOptions === undefined &&
    !isFrozen &&
    isForEddy(request) &&
    !(priorLockfile && (opts.updateNames?.length || (await project.keeps(priorLockfile))))
  ) {
    const staged = await tryEddyFastPath(
      opts,
      project.covers,
      dependencies,
      optionalDependencies,
      tarballCache,
    );
    if (staged.kind === 'adopted') {
      source = 'eddy';
      eddyClosureHash = staged.closureHash;
      eddyResolvedAt = staged.resolvedAt;
      eddyResolvedVia = staged.resolvedVia;
      // The project's keeps its version.
      const { lockfileVersion } = priorLockfile ?? staged.lockfile;
      existingLockfile = { ...staged.lockfile, lockfileVersion };
    } else {
      eddyFallbackReason = staged.reason;
      eddyFallbackCause = staged.cause;
    }
  }

  const cacheHits = new Map<string, boolean>();
  const downloads = createDownloads(fetchCtx, (event) => {
    cacheHits.set(`${event.name}@${event.version}`, event.cacheHit);
    try {
      opts.onPackage?.(event);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(`install onPackage hook threw for ${event.name}@${event.version}: ${reason}`);
    }
  });
  const replacesTree = isFrozen || opts.replacesTree === true;
  const record = isFrozen ? null : await readTreeRecord(opts.vfs, opts.cwd);
  const recorded = (await withoutUnlinked(
    ...([opts.vfs, opts.cwd] as const),
    parseTreeRecord(record) as Lockfile | null,
  )) as Lockfile | null;
  const before = await withoutUnlinked(opts.vfs, opts.cwd, priorLockfile);
  let resolved: ResolvedProject;
  try {
    resolved = await project.resolve(
      {
        ...{ lock: existingLockfile, record: recorded, frozen: isFrozen },
        absentBuilds: absentBuildsOf(recorded),
        isForeign: opts.foreignTree === true,
      },
      downloads,
      source !== 'eddy',
    );
  } catch (error) {
    await downloads.settled();
    throwIfAborted(opts.signal);
    if (source === 'eddy') throw error;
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
  throwIfAborted(opts.signal);
  const { tree, packages, links } = resolved;
  const linked = links.map(({ target }) => target);
  // Downloads end in any order.
  const fetched = [...cacheHits].sort(([a], [b]) => (a < b ? -1 : 1));
  const provenancePackages = fetched.map(([key, cacheHit]): InstallPackageProvenance => {
    const at = key.lastIndexOf('@');
    return {
      ...{ name: key.slice(0, at), version: key.slice(at + 1) },
      transport: cacheHit ? (source === 'eddy' ? 'eddy' : 'cache') : 'registry',
    };
  });
  const shadowPlan = planTrustedAppliedShadowSubstitutions(resolved.substitutions);
  for (const { trigger, acquisition } of shadowPlan.substitutions)
    if (acquisition.kind === 'registry')
      substitutions.redirect(
        ...([trigger.name, trigger.requestedRange] as const),
        ...([acquisition.name, acquisition.version] as const),
      );
  const lockfile = recordShadowSubstitutionPlan(tree.lockfile, shadowPlan);
  const saved =
    tree.saved === tree.lockfile ? lockfile : recordShadowSubstitutionPlan(tree.saved, shadowPlan);
  /** What a recipe stands on: its own install scripts and patches have no place there. */
  const twinPaths = new Set(
    shadowPlan.substitutions.map((fact) => registryAcquisitionInstallPath(fact)),
  );
  const preparedPackages = preflightPackageInstallPaths(packages, linked);
  opts.assertPortablePaths?.([
    ...packageLinkTargets(opts.cwd, preparedPackages, linked),
    ...links.map(({ relativePath }) => joinPath(opts.cwd, relativePath)),
  ]);
  const currentBinSources = [
    ...installPackageBinSources(preparedPackages, shadowPlan),
    ...links.map(({ name, relativePath, manifest }) => ({
      package: { name, bin: normalizePackageBin(name, manifest.bin) },
      nodeModulesDir: relativePath.slice(0, -name.length - 1),
      isLink: true as const,
    })),
  ];
  const bins = await settlePackageBins(
    replacesTree ? null : opts.vfs,
    opts.cwd,
    currentBinSources,
    replacesTree ? null : before,
    lockfile,
    recorded,
  );
  const { scripts } = opts;
  const linkedToRun =
    opts.ignoreScripts === true
      ? []
      : (await linkedScripts(opts.vfs, opts.cwd, links)).filter((pkg) => !scripts?.denies?.(pkg));
  if (!scripts && linkedToRun[0])
    throw installScriptRefusal(linkedToRun[0].name, Object.keys(linkedToRun[0].scripts)[0]);
  const paths = [
    ...preparedPackages.map(({ relativePath }) => relativePath),
    ...shadowPlan.substitutions.map(({ materialization }) => materialization.installPath),
    ...links.map(({ relativePath }) => relativePath),
  ];
  const locked = Object.entries({ ...recorded?.packages, ...before?.packages });
  // `npm ci` takes all that is in them, links too, but goes through none.
  const members = isFrozen ? membersOf(tree.root) : [];
  const emptied = members.map((dir) => `${dir}/node_modules`);
  const kept = paths.filter((path) => !emptied.some((dir) => path.startsWith(`${dir}/`)));
  await assertNoLinkBelow(
    ...([opts.vfs, opts.cwd, [...emptied, ...kept]] as const),
    new Map([
      ...links.map(({ relativePath, text }) => [relativePath, text] as const),
      ...locked.flatMap(([path, { link }]) => (link ? [[path, undefined] as const] : [])),
    ]),
  );
  throwIfAborted(opts.signal);
  opts.beforeLink?.();
  const remover = await treeRemover(
    ...([opts.vfs, opts.cwd] as const),
    [before, recorded, lockfile],
    opts.scripts,
  );
  if (isFrozen) {
    await remover.emptyModules(members);
    await remover.removeModules();
  }
  const skipped = skippedOptionals(tree.root, optionalDependencies);
  const scripted = scripts
    ? scriptedPackages(
        preparedPackages.filter(
          ({ relativePath, package: pkg }) =>
            !pkg.isInstalled &&
            // No script runs of what the lock does not name: a build and what it needs.
            saved.packages[relativePath] !== undefined &&
            !twinPaths.has(relativePath) &&
            !isPatched(pkg.registryName ?? pkg.name, pkg.version),
        ),
        lockfile,
      )
    : [];
  // Not of a tree that has been replaced.
  const proof =
    !replacesTree && isProof(opts.vfs, opts.cwd, record, opts.keptTree === true) ? record : null;
  const { finished: proven, anew } = await finishedPackages(
    opts.vfs,
    opts.cwd,
    record,
    proof !== null,
    preparedPackages.filter(({ relativePath }) => !twinPaths.has(relativePath)),
    lockfile,
    bins.links,
  );
  const finished = new Set(proven);
  const toFill = new Map<string, Awaited<ReturnType<typeof lacking>>>();
  const scriptOwners = new Set(scriptedPackages(preparedPackages, lockfile).map((s) => s.owner));
  const reader = treeReader(opts.vfs, opts.cwd);
  /** By the disk, as npm. */
  const keep = async (isKept: (path: string) => boolean) => {
    for (const prepared of preparedPackages) {
      const { relativePath, package: pkg } = prepared;
      if (replacesTree || pkg.isInstalled || !isKept(relativePath)) continue;
      // The record decided: it stays, or is cleared below, written whole and its scripts run again.
      if (proven.has(relativePath) || anew.has(relativePath)) continue;
      const fill = await lacking(opts.vfs, opts.cwd, prepared, reader);
      if (Object.keys(fill.files).length === 0) finished.add(relativePath);
      toFill.set(relativePath, fill);
    }
  };
  const isInModules = (path: string) => path.startsWith('node_modules/');
  await keep((path) => !isInModules(path));
  const toRun =
    opts.ignoreScripts === true
      ? []
      : scripted.filter((pkg) => !finished.has(pkg.owner) && !scripts!.denies?.(pkg));
  const isThereNow = (path: string) => reader.locate(path).then(Boolean, () => false); // no project yet
  // A script that runs again may count on its neighbours as published: it may have changed them.
  const runsAgain = (await Promise.all(toRun.map(({ owner }) => isThereNow(owner)))).includes(true);
  if (proof === null && !runsAgain)
    await keep((path) => isInModules(path) && !twinPaths.has(path) && !scriptOwners.has(path));
  // As in npm, an unchanged package stays as scripts and patches left it.
  const toLink = preparedPackages.filter(
    ({ relativePath, package: pkg }) => !pkg.isInstalled && !finished.has(relativePath),
  );
  const toWrite = preparedPackages.flatMap((prepared) => {
    const { relativePath, package: pkg } = prepared;
    if (pkg.isInstalled) return [];
    const shim = twinPaths.has(relativePath) ? undefined : shimFilesOf(pkg);
    // An unchanged package gets the files of this rifty's shim alone.
    const { files, modes = {} } =
      toFill.get(relativePath) ?? (finished.has(relativePath) ? { files: {} } : pkg);
    if (!shim && Object.keys({ ...files, ...modes }).length === 0) return [];
    return [{ ...prepared, package: { ...pkg, files: { ...files, ...shim }, modes } }];
  });
  const removed = new Set<string>();
  let changes: TreeUndo | undefined;
  const checkpoint = () => throwIfAborted(opts.signal);
  const turn = takeTurns(opts.isAlone);
  const step = async () => {
    await turn();
    checkpoint();
  };
  try {
    if (toRun.length + linkedToRun.length > 0)
      changes = await treeUndo(opts.vfs, opts.cwd, remover, [...toLink, ...links]);
    // While the record still tells they are to go: cut off, they pass for no package.
    for (const path of anew) await (changes?.discard ?? remover.remove)(`${path}/package.json`);
    await dropTreeRecord(opts.vfs, opts.cwd, remover);
    if (await remover.isModulesLink())
      await (changes?.vacate('node_modules') ?? remover.removeFile('node_modules'));
    // A replaced tree has nothing but what links lead to: what goes there is placed anew.
    if (!replacesTree || paths.some((path) => !path.startsWith('node_modules/')))
      await removeReplacedPackages(
        opts.vfs,
        opts.cwd,
        // Without a lock only the names tell what the user removed.
        replacesTree
          ? {}
          : {
              ...Object.fromEntries(
                (opts.uninstall ?? []).map((name) => [`node_modules/${name}`, {}]),
              ),
              ...recorded?.packages,
              ...before?.packages,
              ...lockfile.packages,
            },
        { ...lockfile, packages: installedEntries(lockfile, new Set(paths)) },
        preparedPackages,
        new Map(links.map(({ relativePath, text }) => [relativePath, text])),
        shadowPlan,
        replacesTree ? new Set(paths) : anew,
        bins.links
          .filter(({ nodeModulesDir, owner }) => finished.has(`${nodeModulesDir}/${owner}`))
          .map(packageBinPath),
        step,
        remover,
        changes?.discard ?? remover.remove,
      );
    await linkInstallPackageFiles(opts.vfs, opts.cwd, toWrite, step);
    await linkInstallLinks(opts.vfs, opts.cwd, links, step);
    await materializeRegistryShadowSubstitutions(
      opts.vfs,
      opts.cwd,
      shadowPlan,
      substitutions.line,
      checkpoint,
    );
    const isThere = (path: string) => !removed.has(path);
    const linkBins = async (linked: boolean) => {
      const claims = bins.links.filter(
        ({ nodeModulesDir, owner, isLink = false }) =>
          isLink === linked && isThere(`${nodeModulesDir}/${owner}`),
      );
      for (const claim of claims) await changes?.vacate(packageBinPath(claim));
      await linkBinsWith(remover, opts.vfs, opts.cwd, claims, step);
      if (linked) return;
      reportInternalsShims(
        preparedPackages.flatMap(({ package: pkg, relativePath }) =>
          twinPaths.has(relativePath) || pkg.isInstalled || !isThere(relativePath) ? [] : [pkg],
        ),
        substitutions.line,
      );
    };
    if (toRun.length + linkedToRun.length === 0) {
      await linkBins(false);
      await linkBins(true);
    } else {
      const run = (event: InstallScriptEvent, packages = toRun) =>
        runInstallScripts(event, packages, {
          ...{ cwd: opts.cwd, lockfile, host: scripts!, removed },
          optionalSet: (path) => optionalPaths(resolved, path),
          checkpoint,
        });
      const work = async () => {
        await run('preinstall');
        await linkBins(false);
        await run('install');
        await run('postinstall');
        await run('preinstall', linkedToRun);
        await run('prepare', linkedToRun);
        await linkBins(true); // `prepare` may have built one
        await run('install', linkedToRun);
        await run('postinstall', linkedToRun);
      };
      await (scripts!.during ? scripts!.during(shadowPlan, work) : work());
      for (const { nodeModulesDir, owner, command } of bins.links)
        if (!isThere(`${nodeModulesDir}/${owner}`))
          await remover.removeFile(`${nodeModulesDir}/.bin/${command}`);
    }
    // Last: an install that fails above keeps every launcher it found.
    for (const path of bins.removed) {
      checkpoint();
      await (changes?.vacate(path) ?? remover.removeFile(path));
    }
    for (const path of removed) await remover.remove(path);
    // A cancel meanwhile is one during the scripts: where some ran, the tree goes back.
    await opts.beforeLock?.();
    checkpoint();
  } catch (error) {
    if (changes !== undefined) {
      await changes.undo().catch((failed: Error) => opts.onWarning?.(failed.message));
      if (proof !== null) await restoreTreeRecord(opts.vfs, opts.cwd, proof);
    }
    throwIfAborted(opts.signal);
    throw error;
  }
  // Diff-before-write preserves user-visible mtime on a no-op install (ADR-0023).
  if (!isFrozen) await writeLockfileIfChanged(opts.vfs, opts.cwd, saved);
  await changes?.done();
  const installedPackages = preparedPackages.filter(
    ({ relativePath }) => !removed.has(relativePath),
  );
  // A binding is in no lock: the record alone tells it is there.
  if (scripts || isFrozen || resolved.bindings.length + resolved.absentBuilds.length > 0)
    await writeTreeRecord(
      opts.vfs,
      opts.cwd,
      // Not what left from inside a tarball, with all below it.
      {
        ...lockfile,
        packages: Object.fromEntries(
          Object.entries(lockfile.packages).filter(
            ([path]) => ![...removed].some((gone) => `${path}/`.startsWith(`${gone}/`)),
          ),
        ),
      },
      new Set([
        ...paths.filter((path) => !removed.has(path)),
        ...links
          .filter(({ relativePath }) => !removed.has(relativePath))
          .map(({ target }) => target),
      ]),
      resolved.absentBuilds,
    );
  throwIfAborted(opts.signal);
  for (const { of, name, version, location } of resolved.bindings) {
    if (removed.has(location)) continue; // with its package, whose script failed
    substitutions.line(
      `npm: ${of} runs on its WebAssembly build ${name}@${version}, which it does not list`,
    );
  }
  substitutions.flush();
  const result: InstallResult = {
    packages: [
      ...installedPackages.map(({ package: pkg }) => pkg),
      ...links
        .filter(({ relativePath }) => !removed.has(relativePath))
        .map(({ name, version, relativePath }) => ({
          ...{ name, version, files: {}, dependencies: {}, installPath: relativePath },
        })),
    ],
    lockfile: saved,
    conflicts: [],
    ...(Object.keys(skipped).length === 0 ? {} : { skippedOptionalDependencies: skipped }),
    ...(scripts ? { installScripts: scripted.filter(({ owner }) => !removed.has(owner)) } : {}),
    provenance: {
      resolution: resolved.resolution,
      packages: provenancePackages,
      ...(eddyFallbackReason === undefined ? {} : { eddyFallback: { reason: eddyFallbackReason } }),
    },
    source,
    ...(eddyClosureHash === undefined ? {} : { closureHash: eddyClosureHash }),
    ...(eddyResolvedAt === undefined ? {} : { resolvedAt: eddyResolvedAt }),
    ...(eddyResolvedVia === undefined ? {} : { resolvedVia: eddyResolvedVia }),
  };
  recordShadowSubstitutionPlanForInstallResult(result, shadowPlan, resolved.ownPaths);
  return result;
}

/** What goes with an optional package whose script failed. */
function optionalPaths({ tree, npm }: ResolvedProject, path: string): readonly string[] {
  // One in a tarball is no place of its own: npm's tree has it all the same.
  const node =
    placedPackages(tree.root).find(({ location }) => location === path) ??
    tree.root.inventory.get(path);
  if (!node) return [path];
  const gone = [...npm.dropOptional(node)].map(({ location }) => location);
  // Not the directory a link that goes leads to.
  return [...gone, ...tree.leaveOut()].filter(isOwnPlace);
}

function skippedOptionals(
  root: ArboristNode,
  optionalDependencies: Readonly<Record<string, string>>,
): NonNullable<InstallResult['skippedOptionalDependencies']> {
  const skipped: Record<string, { name: string; version: string } | null> = {};
  for (const name of Object.keys(optionalDependencies)) {
    const node = root.edgesOut.get(name)?.to;
    if (!node?.version) skipped[name] = null;
    else if (node.inert) skipped[name] = { name: node.packageName, version: node.version };
  }
  return skipped;
}
