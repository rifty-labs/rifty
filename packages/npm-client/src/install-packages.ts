/** Downloads the packages of a tree and settles which of them reach the disk. */
import { builtinRecipeForTier } from '@riftydev/shadow-registry/internal';
import { runsOnThreads, threadsRefused } from '@riftydev/shadow-registry/runtime/threaded-bindings';
import {
  type FetchAndUnpackCtx,
  type FetchAndUnpackResult,
  fetchAndUnpackToCache,
} from './fetch-and-unpack.ts';
import type { Npm } from './ideal-tree.ts';
import { type InstallTree, type TreePolicy, placedPackages } from './install-tree.ts';
import { installScriptOf, installScriptRefusal } from './installer-request.ts';
import type { ArboristEdge, ArboristNode } from './internal/arborist/arborist-types.ts';
import { substitutionRecipe } from './internal/shadow/admission.ts';
import {
  type AppliedShadowSubstitution,
  attestBuiltinShadowSubstitution,
} from './internal/shadow/planner.ts';
import { assertRegistryShadowProjection } from './internal/shadow/registry-projection.ts';
import {
  BAD_ARCHIVE,
  type SubstitutedPackage,
  type TwinOrigin,
  assertTwinTarball,
  companionError,
  twinDownloadError,
} from './internal/shadow/substitution.ts';
import type { Lockfile, NormalizedResolvedPackage } from './linker.ts';
import { assertNativeSupported, nativeSupported } from './native-gate.ts';
import { normalizePackageBin } from './package-bin.ts';
import { KeyNotSentError } from './registry.ts';
import { assertShimSupported, isPatched } from './shadow-shims.ts';
import { extractPackageTarGz } from './unpacker.ts';
import { throwIfAborted } from './utils/abort-signal.ts';
import { Semaphore } from './utils/semaphore.ts';

/** A package from a tarball of its own, at its path. */
export type PlacedPackage = NormalizedResolvedPackage & {
  /** The registry's name, where the directory's is an alias. */
  readonly registryName?: string;
  readonly resolved: string;
  /** Null: installed, and neither the lock nor the registry tells it. */
  readonly integrity: string | null;
  readonly hasInstallScript?: true;
  /** Could not be downloaded and is on disk already: nothing of it is written. */
  readonly isInstalled?: true;
  readonly installPath: string;
};

/** A directory of the user's own, or another place in the tree, that `node_modules` leads to. */
export interface PlacedLink {
  readonly name: string;
  readonly version: string;
  readonly relativePath: string;
  /** The link's text. */
  readonly text: string;
  /** Where it leads, from the project. */
  readonly target: string;
  readonly manifest: Readonly<Record<string, unknown>>;
}

export interface InstallPackages {
  readonly packages: readonly PlacedPackage[];
  readonly links: readonly PlacedLink[];
  readonly substitutions: readonly AppliedShadowSubstitution[];
  /** Twins nobody but rifty asked for: they bring no commands (their `bin` is in the lock). */
  readonly ownTwins: ReadonlySet<string>;
  /** They stay in the lock and not on disk. */
  readonly dropped: Dropped;
}

/** Optional packages that failed, each with the error it goes for. */
export type Dropped = ReadonlyMap<ArboristNode, unknown>;

interface Unpacked {
  readonly files: Record<string, Uint8Array>;
  readonly modes: Record<string, number>;
  readonly integrity: string;
}

const FETCH_CONCURRENCY = 8;

/** Tarballs by what they are, each downloaded once; one tree after another may ask. */
export function createDownloads(
  ctx: FetchAndUnpackCtx,
  onPackage: (event: { name: string; version: string; cacheHit: boolean }) => void,
) {
  const slots = new Semaphore(FETCH_CONCURRENCY);
  const started = new Map<string, Promise<Unpacked>>();
  const unpack = async ({ name, packageName, version, resolved, integrity }: ArboristNode) => {
    const spec = {
      ...{ name: packageName, version, resolved: resolved! },
      ...(integrity && { integrity }),
    };
    // npm asks for an alias by its own name.
    const getTarball = (url: string) => ctx.getTarball(url, name);
    const got: FetchAndUnpackResult = await slots.run(() =>
      fetchAndUnpackToCache(spec, { ...ctx, getTarball }),
    );
    onPackage({ name, version, cacheHit: got.cacheHit });
    const files = await extractPackageTarGz(got.bytes).catch((error) => {
      if (error.code === 'EINVALIDPACKAGETAR' || error.name === 'NotImplementedError') throw error;
      throw badArchive(`${packageName}@${version}`, error);
    });
    return { ...files, integrity: got.integrity };
  };
  const start = (node: ArboristNode): Promise<Unpacked> => {
    const { name, packageName, version, resolved, integrity } = node;
    const key = JSON.stringify([name, packageName, version, resolved, integrity]);
    let download = started.get(key);
    if (download === undefined) {
      download = unpack(node);
      started.set(key, download);
      // Whoever needs it awaits it; until then a failure is not an unhandled one.
      void download.catch(() => {});
    }
    return download;
  };
  return { start, settled: () => Promise.allSettled(started.values()) };
}

/** npm's code; the engine's own words may be none. */
function badArchive(id: string, cause: unknown): Error {
  const error = new Error(`${id}: its tarball cannot be unpacked`, { cause });
  return Object.assign(error, { code: BAD_ARCHIVE });
}

export type Downloads = ReturnType<typeof createDownloads>;

/**
 * What may not be installed, and all that goes with it; a required one fails the install before
 * anything is downloaded.
 */
export function refusedPackages(root: ArboristNode, policy: PackagePolicy, npm: Npm): Dropped {
  const out = new Map<ArboristNode, unknown>();
  for (const node of placedPackages(root)) {
    if (node.inert) continue;
    const error = refusal(node, policy);
    if (error) leaveOut(node, error, npm, out);
  }
  return out;
}

export interface PackagePolicy extends TreePolicy {
  readonly refusesScripts: boolean;
}

function leaveOut(
  node: ArboristNode,
  error: unknown,
  npm: Npm,
  out: Map<ArboristNode, unknown>,
): void {
  if (!node.optional) throw error;
  for (const gone of npm.dropOptional(node)) if (!out.has(gone)) out.set(gone, error);
}

/** `unread`: the errors of packages the tree is without, by the name the registry was asked for. */
export interface Omissions {
  readonly dropped: Dropped;
  readonly unread: ReadonlyMap<string, unknown>;
}

/** The name and the range of `npm:<name>@<range>`. */
export function aliasOf(spec: string): readonly [string, string] | undefined {
  const [, name, range] = /^npm:(@?[^@]+)(?:@(.*))?$/.exec(spec) ?? [];
  return name === undefined ? undefined : [name, range || '*'];
}

const platformOf = ({ package: pkg }: ArboristNode) =>
  pkg as { readonly cpu?: string[]; readonly os?: string[] };

/** Why the tree is without what `edge` asks for: its own error, or that of a package it needs. None
 * when it is there, or not for this platform. */
export function omissionOf(
  { name, spec, to }: ArboristEdge,
  omissions: Omissions,
  seen = new Set<ArboristNode>(),
): unknown {
  if (!to?.version) return omissions.unread.get(aliasOf(spec)?.[0] ?? name);
  const own = omissions.dropped.get(to);
  if (own !== undefined || !to.inert || seen.has(to)) return own;
  const { cpu, os } = platformOf(to);
  if (os || !nativeSupported({ cpu })) return undefined;
  seen.add(to);
  for (const edge of to.edgesOut.values()) {
    if (edge.type !== 'prod' && edge.type !== 'peer') continue;
    const error = omissionOf(edge, omissions, seen);
    if (error !== undefined) return error;
  }
  return undefined;
}

/** The install passes: what needs none of them runs (`rolldown-wasm-shared-memory-ceiling`). */
export function warnThreaded(
  { root }: InstallTree,
  { runtimeTier }: TreePolicy,
  onWarning?: (line: string) => void,
): void {
  if (runtimeTier !== 'no-coi') return;
  const placed = placedPackages(root).filter(({ inert }) => !inert);
  const required = new Set(placed.filter((n) => !n.optional).map((n) => n.packageName));
  for (const name of new Set(placed.map((node) => node.packageName))) {
    const user = runsOnThreads(name);
    if (user && required.has(user))
      onWarning?.(`${user} will not run on this page: ${threadsRefused(name)}`);
  }
}

/**
 * They run here without: a build Next.js downloads, `yuku`'s own inside its JS, `chromadb`, whose
 * command alone is native, and those rifty has its own for.
 */
const RUNS_WITHOUT: ReadonlySet<string> = new Set([
  ...['next', 'yuku', 'chromadb'],
  ...['typescript', '@parcel/watcher'],
]);
/** Their scripts download the native part or build it; nothing in the manifest says so. */
const NATIVE_BY_SCRIPT: ReadonlySet<string> = new Set(['cypress', 'better-sqlite3']);

/** Required, and its loader will find nothing: what it advises then does not help here. */
export function warnNativeOnly(
  { root, bindings }: InstallTree,
  policy: TreePolicy,
  { packages }: Pick<InstallPackages, 'packages'>,
  onWarning?: (line: string) => void,
): void {
  const lines = new Set<string>();
  // `nx` 22 carries its WebAssembly build itself.
  const withOwn = new Set(
    packages
      .filter(({ files }) => Object.keys(files).some((path) => path.endsWith('.wasm')))
      .map(({ installPath }) => installPath),
  );
  for (const node of placedPackages(root)) {
    const { inert, optional, location, packageName: name, version } = node;
    if (inert || optional || bindings.has(location) || withOwn.has(location)) continue;
    if (RUNS_WITHOUT.has(name) || isPatched(name, version)) continue;
    // Substituted; under an alias it loads through its twin.
    if (builtinRecipeForTier(name, policy.runtimeTier)) continue;
    if (!NATIVE_BY_SCRIPT.has(name) && !hasOnlyNativeBuilds(node)) continue;
    // A page without isolation has no `node:sqlite` (`net/sqlite-registration-path`).
    const instead = name === 'better-sqlite3' && policy.runtimeTier === 'coi';
    lines.add(
      `${name}@${version} has only native builds and will not run here${instead ? '; node:sqlite does' : ''}`,
    );
  }
  for (const line of lines) onWarning?.(line);
}

/** Its own builds, by name: `@scope/…` of its scope, or its name within theirs. Others' only help it along. */
function hasOnlyNativeBuilds({ packageName, edgesOut }: ArboristNode): boolean {
  const [scope, own] = packageName.startsWith('@')
    ? packageName.split('/')
    : [undefined, packageName];
  const builds = [...edgesOut.values()].filter(
    ({ name, type }) =>
      type === 'optional' && (name.includes(own ?? '') || name.startsWith(`${scope}/`)),
  );
  return (
    builds.length > 1 &&
    builds.every(({ to }) => to?.inert && !nativeSupported({ cpu: platformOf(to).cpu }))
  );
}

/** npm says nothing of them; rifty has reasons of its own. */
export function warnLeftOut(
  { root, leftOut, bindings }: InstallTree,
  policy: TreePolicy,
  omissions: Omissions,
  onWarning?: (line: string) => void,
): void {
  const withoutKey = new Map<string, string>();
  for (const from of [root, ...placedPackages(root)]) {
    if (from.inert || isSubstituted(from, policy)) continue;
    for (const edge of from.edgesOut.values()) {
      const { name, spec, type, to } = edge;
      if (type !== 'optional' || (to && leftOut.has(to.location))) continue;
      if (bindings.get(from.location)?.name === name) continue; // told of its package
      const error = omissionOf(edge, omissions);
      if (error instanceof KeyNotSentError && onWarning)
        withoutKey.set(error.packageName, error.message);
      else if (error !== undefined)
        console.warn(
          `optional dependency ${name}@${spec} of ${from.packageName} could not be installed: ${error instanceof Error ? error.message : error}`,
        );
      else if (to?.inert && !nativeSupported({ cpu: platformOf(to).cpu }))
        console.warn(
          `npm: skipped optional native dependency ${name}@${spec} (expected — rifty runs JS+WASI only, ADR-0051)`,
        );
      else if (to?.inert)
        console.warn(
          `npm: skipped optional dependency ${name}@${spec} (os: ${JSON.stringify(platformOf(to).os)})`,
        );
    }
  }
  for (const [name, reason] of withoutKey) onWarning?.(`optional ${name} is left out: ${reason}`);
}

function refusal(node: ArboristNode, policy: PackagePolicy): unknown {
  if (node.isLink) return undefined;
  const { packageName: name, version } = node;
  const refused = policy.refused.get(`${name}@${version}`);
  if (refused) return refused;
  try {
    assertShimSupported({ name, version, optionalDependencies: optionalDependenciesOf(node) });
    if (isSubstituted(node, policy) || isPatched(name, version)) return undefined;
    // Under `--force` npm does not ask.
    const { cpu, os } = node.package as { readonly cpu?: string[]; readonly os?: string[] };
    assertNativeSupported(name, version, { cpu, os });
    return policy.refusesScripts && hasScripts(node)
      ? installScriptRefusal(`${name}@${version}`, installScriptOf(scriptsOf(node)))
      : undefined;
  } catch (error) {
    return error;
  }
}

const scriptsOf = (node: ArboristNode) =>
  node.package.scripts as Record<string, string> | undefined;

const hasScripts = (node: ArboristNode) =>
  node.package.hasInstallScript === true || installScriptOf(scriptsOf(node)) !== undefined;

const optionalDependenciesOf = (node: ArboristNode) =>
  (node.package.optionalDependencies ?? {}) as Record<string, string>;

/** Its own tarball is never downloaded: the recipe's files go there. */
export function isSubstituted(node: ArboristNode, policy: TreePolicy): boolean {
  return recipeAt(node, policy) !== undefined;
}

function recipeAt({ name, packageName, version, isLink }: ArboristNode, policy: TreePolicy) {
  return name === packageName && !isLink && !policy.keepsOriginal(name)
    ? substitutionRecipe(name, version, policy.runtimeTier)
    : undefined;
}

/** What a twin that cannot be downloaded stands in for. */
function substitutedBy(twin: ArboristNode, policy: TreePolicy): SubstitutedPackage | undefined {
  for (const { from } of twin.edgesIn) {
    const recipe = recipeAt(from, policy);
    if (recipe?.acquisition.kind === 'registry' && recipe.acquisition.name === twin.name)
      return {
        ...{ recipeId: recipe.id, locked: `${from.name}@${from.version}` },
        ...{ substitute: `${twin.packageName}@${twin.version}`, resolved: twin.resolved! },
      };
  }
  return undefined;
}

/** For what is said of a failed download. */
export interface DownloadFacts {
  readonly signal: AbortSignal | undefined;
  readonly hasRegistry: boolean;
  originOf(node: ArboristNode): TwinOrigin;
  /** Whether `node_modules` has this package at its place. */
  isInstalled(node: ArboristNode): Promise<boolean>;
}

export async function installPackages(
  { root, twins, lockfile, leaveOut: leaveOutReplaced }: InstallTree,
  refused: Dropped,
  policy: PackagePolicy,
  npm: Npm,
  downloads: Downloads,
  { signal, hasRegistry, originOf, isInstalled }: DownloadFacts,
): Promise<InstallPackages> {
  const placed = placedPackages(root);
  const dropped = new Map(refused);
  const unpacked = new Map<ArboristNode, Unpacked>();
  const installed = new Set<ArboristNode>();
  for (const node of placed) {
    if (node.inert || node.isLink || isSubstituted(node, policy)) continue;
    try {
      unpacked.set(node, await downloads.start(node));
    } catch (error) {
      throwIfAborted(signal);
      // A tarball that writes outside its package: no matter who can do without it.
      if ((error as { readonly code?: unknown }).code === 'EINVALIDPACKAGETAR') throw error;
      const owner = substitutedBy(node, policy);
      // npm downloads nothing it has. TODO(backlog: npm-client/installed-packages-are-fetched-again)
      if (node.optional && !(owner && !node.integrity) && (await isInstalled(node))) {
        installed.add(node);
        continue;
      }
      const patched = [...node.edgesIn].find(
        ({ from }) => twins.get(from.location)?.[node.name] && !isSubstituted(from, policy),
      )?.from;
      if (patched) throw companionError(`${patched.name}@${patched.version}`, node, error);
      leaveOut(
        node,
        owner ? twinDownloadError(owner, originOf(node), hasRegistry, error) : error,
        npm,
        dropped,
      );
    }
  }
  if (dropped.size > refused.size) leaveOutReplaced();
  const kept = placed.filter((node) => !node.inert);
  const packages: PlacedPackage[] = [];
  const links: PlacedLink[] = [];
  const substitutions: AppliedShadowSubstitution[] = [];
  const ownTwins = new Set<string>();
  for (const node of kept) {
    if (node.isLink) {
      const { name, version, location, target } = node;
      links.push({
        ...{ name, version, relativePath: location, text: node.resolved!.slice('file:'.length) },
        ...{ target: target.location, manifest: node.package },
      });
      continue;
    }
    const got = unpacked.get(node);
    if (got !== undefined || installed.has(node)) {
      const { name, packageName, version, location } = node;
      const isTwinOf = ({ from }: ArboristEdge) => twins.get(from.location)?.[name] !== undefined;
      const edges = [...node.edgesIn];
      const isOwn =
        edges.some(isTwinOf) &&
        edges.every((edge) => isTwinOf(edge) || edge.type === 'peerOptional' || edge.from.inert);
      if (isOwn) ownTwins.add(location);
      const bin = normalizePackageBin(packageName, node.package.bin);
      const { files, modes } = got ?? { files: {}, modes: {} };
      const { integrity } = got ?? node;
      if (integrity) recordIntegrity(lockfile, location, integrity);
      packages.push({
        ...{ name, version, files, integrity, installPath: location, resolved: node.resolved! },
        dependencies: (node.package.dependencies ?? {}) as Record<string, string>,
        ...(packageName !== name && { registryName: packageName }),
        ...(Object.keys(modes).length > 0 && { modes }),
        ...(bin && !isOwn && { bin }),
        ...(hasScripts(node) && { hasInstallScript: true as const }),
        ...(!got && { isInstalled: true as const }),
      });
      continue;
    }
    const recipe = recipeAt(node, policy);
    if (recipe?.acquisition.kind !== 'registry')
      throw new TypeError(`${node.location} has neither a tarball nor a substitute`);
    const twin = node.edgesOut.get(recipe.acquisition.name)?.to;
    const source = twin && unpacked.get(twin);
    const integrity = source?.integrity ?? twin?.integrity;
    if (!twin || !integrity || !(source || installed.has(twin)))
      throw new TypeError(`${node.location} has no twin in the tree`);
    const projection = assertRegistryShadowProjection(recipe, twin.package, true);
    if (source)
      assertTwinTarball(recipe, projection, source.files, `${twin.packageName}@${twin.version}`);
    const [asker] = [...node.edgesIn].sort((a, b) => (a.from.location < b.from.location ? -1 : 1));
    substitutions.push(
      attestBuiltinShadowSubstitution({
        substitutionId: recipe.id,
        trigger: {
          name: node.name,
          requestedRange: asker?.spec || null,
          version: recipe.trigger.version,
        },
        installPath: node.location,
        acquisition: {
          ...{ kind: 'registry', name: twin.packageName, version: twin.version },
          ...{ resolved: twin.resolved!, integrity },
          installPath: twin.location,
        },
      }),
    );
  }
  return { packages, links, substitutions, ownTwins, dropped };
}

/**
 * Lock entries not on disk that only `own` packages (rifty's twins, those it picked another version
 * of) ask for: no edge of the project's tree leads to them. Arborist's edges decide, never a path.
 * A bundled one is in its parent's tarball, so on disk.
 */
export function askedOnlyBy(root: ArboristNode, own: Iterable<ArboristNode>): readonly string[] {
  const asking = new Set(own);
  return [...root.inventory.values()]
    .filter(
      ({ inert, inDepBundle, edgesIn }) =>
        inert &&
        !inDepBundle &&
        edgesIn.size > 0 &&
        [...edgesIn].every(({ from }) => asking.has(from)),
    )
    .map(({ location }) => location);
}

/** Of a package whose registry gives none: where npm has the field, before all but these three. */
export function recordIntegrity({ packages }: Lockfile, location: string, integrity: string): void {
  const entry = packages[location]!;
  if (entry.integrity) return;
  const { name, version, resolved, ...rest } = entry;
  const start = { ...(name && { name }), version, ...(resolved && { resolved }) };
  packages[location] = { ...start, integrity, ...rest };
}
