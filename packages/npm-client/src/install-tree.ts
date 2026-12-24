/**
 * What an install puts where (ADR-0665). npm's Arborist places every package. What rifty adds, the
 * twins of packages that need native code, and what came inside tarballs is written into the lock
 * Arborist reads next: so npm places it too, around the tree it already has.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type {
  BuiltinShadowSubstitutionRecipe,
  ShadowRuntimeTier,
} from '@riftydev/shadow-registry/internal';
import type { IdealTreeRequest, Npm } from './ideal-tree.ts';
import type { ArboristNode } from './internal/arborist/arborist-types.ts';
import { isOutOfReach, isProven, substitutionRecipe } from './internal/shadow/admission.ts';
import { assertRegistryShadowProjection } from './internal/shadow/registry-projection.ts';
import { companionError } from './internal/shadow/substitution.ts';
import type { Lockfile, LockfileEntry } from './linker.ts';
import { isInTarball, lockfilePathBareName, pinnedEntryForParent } from './lockfile-lookup.ts';
import type { VersionManifest } from './registry.ts';
import { companionRequestsFor } from './shadow-shims.ts';

/** Twins by the path of the package they stand beside. npm knows nothing of these edges. */
export type TwinEdges = ReadonlyMap<string, Readonly<Record<string, string>>>;

export interface InstallTree {
  readonly root: ArboristNode;
  /** npm's lock of the tree, the twins in it, their edges not. */
  readonly lockfile: Lockfile;
  readonly twins: TwinEdges;
}

/** The lock an install starts from, and npm's record of `node_modules`. */
export interface PriorTree {
  readonly lock: Lockfile | null;
  readonly record: Lockfile | null;
}

export interface TreePolicy {
  readonly runtimeTier: ShadowRuntimeTier | undefined;
  /** The project's own override names what goes there: no substitute. */
  keepsOriginal(name: string): boolean;
  /** Optional packages, `name@version`, whose twin cannot be had. */
  readonly refused: Map<string, unknown>;
}

type Entry = LockfileEntry & Record<string, unknown>;

/**
 * The packages `node_modules` gets a directory for from a tarball of their own, in npm's order.
 * npm keeps a lock's entry for a folder elsewhere in its tree and leaves it alone.
 */
export function placedPackages(root: ArboristNode): readonly ArboristNode[] {
  return [...root.inventory.values()].filter(
    ({ location, inert, inDepBundle, extraneous, resolved }) =>
      /(^|\/)node_modules\//.test(location) &&
      !inert &&
      !inDepBundle &&
      // One that came in a tarball and nobody asks for.
      !(extraneous && !resolved),
  );
}

/**
 * The finished tree. `filesOf` is asked for the tarballs once every twin is placed: what is bundled
 * in them can still change the tree.
 */
export async function resolveInstallTree(
  npm: Npm,
  policy: TreePolicy,
  prior: PriorTree,
  request: IdealTreeRequest,
  filesOf: (
    root: ArboristNode,
  ) => Promise<ReadonlyMap<string, Readonly<Record<string, Uint8Array>>>>,
): Promise<InstallTree> {
  const asked = new Set(request.add?.map((spec) => spec.slice(0, spec.indexOf('@', 1))));
  const known = (lock: Lockfile | null) => lock && textWithTwins(policy, lock, asked);
  let root = await npm.idealTree(
    { lock: known(prior.lock), ...(prior.record && { record: known(prior.record)! }) },
    request,
  );
  const bundled = new Set<string>();
  const given = new Set<string>();
  for (;;) {
    const lock = root.meta.commit() as Lockfile;
    const placed = placedPackages(root);
    const bare = await fillBareEntries(npm, lock, placed);
    const optional = new Set(
      placed.filter((node) => node.optional).map(({ location }) => location),
    );
    const { twins, missing } = addTwins(
      ...([lock, policy] as const),
      placed.map(({ location }) => location),
      optional,
    );
    await Promise.all(
      missing.map(async (twin) => {
        const { at, of, name, recipe } = twin;
        await assertTwin(npm, twin).catch((error) => {
          if (!recipe) throw companionError(of, twin, error);
          if (!optional.has(at)) throw error;
          policy.refused.set(of, error);
          removeEdges(lock.packages[at]!, { [name]: '' });
        });
      }),
    );
    // A twin the project had anyway needs its edge in the tree too, not in the text alone.
    const isLinked = placed.every(({ location, edgesOut }) =>
      Object.keys(twins.get(location) ?? {}).every((name) => edgesOut.has(name)),
    );
    const isPlaced = missing.length === 0 && !bare && isLinked;
    const added = isPlaced ? await addBundled(npm, lock, placed, await filesOf(root), bundled) : [];
    // Nobody depends on a bundled package npm has dropped once. It stays, `extraneous` in the lock.
    const prune = added.length === 0 || added.some((path) => !bundled.has(path));
    for (const path of added) bundled.add(path);
    const text = JSON.stringify(lock);
    // npm drops these copies each time; they are on disk with their tarball.
    const isRepeated = given.has(text + prune);
    if (isRepeated && !isPlaced)
      throw new NotImplementedError(
        'npm-client.twin-placement',
        `npm does not keep what ${[...twins.keys()].join(', ')} runs on`,
      );
    if (isPlaced && (added.length === 0 || isRepeated)) {
      for (const [path, edges] of twins) removeEdges(lock.packages[path]!, edges);
      return { root, lockfile: JSON.parse(npm.lockText(lock)) as Lockfile, twins };
    }
    given.add(text + prune);
    root = await npm.idealTree({ lock: text }, { prune });
  }
}

/** Reads a lock the way `resolveInstallTree` starts. */
export async function answersAlone(npm: Npm, policy: TreePolicy, lock: Lockfile): Promise<void> {
  await npm.idealTree({ lock: textWithTwins(policy, lock) });
}

/**
 * The lock with the edges to those twins it has: else npm drops them as nobody's. Where the only
 * substitute is for another version, npm picks again if its own lock or the user's request leads
 * there; a version rifty recorded is refused, not moved.
 */
function textWithTwins(
  policy: TreePolicy,
  lock: Lockfile,
  asked: ReadonlySet<string> = new Set(),
): string {
  const entries = Object.entries(lock.packages).map(([path, entry]) => [path, { ...entry }]);
  const copy: Lockfile = { ...lock, packages: Object.fromEntries(entries) };
  for (const [path, entry] of Object.entries(copy.packages)) {
    const at = lockfilePathBareName(path);
    // Older rifty's own scheme: no address npm can ask.
    if (entry.resolved?.startsWith('rifty:')) Reflect.deleteProperty(entry, 'resolved');
    if (isInTarball(copy, path) || (entry.name ?? at) !== at) continue;
    if (policy.keepsOriginal(at)) {
      // Pinned as a substitute: says nothing of what the override asks for.
      if (entry.riftyShadowRecipe) delete copy.packages[path];
      continue;
    }
    const isAsked = asked.has(at) && path === `node_modules/${at}`;
    if (entry.riftyShadowRecipe && !isAsked) continue;
    if (
      isOutOfReach(at, entry.version, policy.runtimeTier) ||
      (isAsked && !isProven(at, entry.version, policy.runtimeTier))
    )
      delete copy.packages[path];
  }
  for (const [path, entry] of Object.entries(copy.packages)) {
    if (isInTarball(copy, path)) continue;
    let wanted: Readonly<Record<string, string>>;
    try {
      wanted = twinsOf(path, entry, policy);
    } catch {
      continue; // refused once it is in the tree: the request may be gone
    }
    for (const [name, version] of Object.entries(wanted))
      if (pinnedEntryForParent(copy, name, path)?.entry.version === version)
        entry.dependencies = { ...entry.dependencies, [name]: version };
  }
  return JSON.stringify(copy);
}

function addTwins(
  lock: Lockfile,
  policy: TreePolicy,
  paths: readonly string[],
  optional: ReadonlySet<string>,
): { readonly twins: TwinEdges; readonly missing: readonly MissingTwin[] } {
  const twins = new Map<string, Readonly<Record<string, string>>>();
  const missing: MissingTwin[] = [];
  for (const path of paths) {
    const entry = lock.packages[path]!;
    const of = `${lockfilePathBareName(path)}@${entry.version}`;
    let recipe: BuiltinShadowSubstitutionRecipe | undefined;
    try {
      recipe = recipeOf(path, entry, policy);
    } catch (error) {
      if (!optional.has(path)) throw error;
      policy.refused.set(of, error);
    }
    const wanted = twinsOf(path, entry, policy);
    if (Object.keys(wanted).length === 0) continue;
    const bundled = [entry.bundleDependencies ?? []].flat().find((name) => name in wanted);
    // npm leaves a bundled name as it is, so none of ours would ever be placed.
    if (bundled !== undefined)
      throw new NotImplementedError('npm-client.bundled-twin', `${path} brings its own ${bundled}`);
    twins.set(path, wanted);
    entry.dependencies = { ...entry.dependencies, ...wanted };
    for (const [name, version] of Object.entries(wanted))
      if (pinnedEntryForParent(lock, name, path)?.entry.version !== version)
        missing.push({
          ...{ at: path, of, name, version, recipe },
        });
  }
  return { twins, missing };
}

interface MissingTwin {
  /** The path of the package it is for, and its `name@version`. */
  readonly at: string;
  readonly of: string;
  readonly name: string;
  readonly version: string;
  /** Of a substitute; a companion of a patched package has none. */
  readonly recipe: BuiltinShadowSubstitutionRecipe | undefined;
}

/** Refused before npm resolves what the twin depends on. */
async function assertTwin(npm: Npm, { of, name, version, recipe }: MissingTwin): Promise<void> {
  const manifest = await npm.manifest(name, version).catch((error) => {
    if (error.code !== 'ETARGET') throw error;
    throw new NotImplementedError(
      `${of.slice(0, of.lastIndexOf('@'))}.version`,
      `${of} runs on its twin ${name}@${version}, which is not published`,
    );
  });
  if (!recipe) return;
  const projection = assertRegistryShadowProjection(recipe, manifest as Partial<VersionManifest>);
  const omitted = Object.keys(projection.omittedOptionalDependencies);
  if (omitted.length > 0) npm.omitOptional(name, version, omitted);
}

/** No package that has a twin depends on it by itself. */
function twinsOf(
  path: string,
  entry: LockfileEntry,
  policy: TreePolicy,
): Readonly<Record<string, string>> {
  if (path === '' || entry.link || !entry.version) return {};
  const recipe = recipeOf(path, entry, policy);
  return {
    ...companionRequestsFor(entry.name ?? lockfilePathBareName(path), entry.version),
    ...(recipe?.acquisition.kind === 'registry' && {
      [recipe.acquisition.name]: recipe.acquisition.version,
    }),
  };
}

function recipeOf(path: string, { name, version }: LockfileEntry, policy: TreePolicy) {
  const at = lockfilePathBareName(path);
  if ((name ?? at) !== at || policy.keepsOriginal(at) || policy.refused.has(`${at}@${version}`))
    return undefined;
  return substitutionRecipe(at, version, policy.runtimeTier);
}

function removeEdges(entry: LockfileEntry, edges: Readonly<Record<string, string>>): void {
  const kept = Object.entries(entry.dependencies ?? {}).filter(([name]) => !(name in edges));
  if (kept.length > 0) entry.dependencies = Object.fromEntries(kept);
  else Reflect.deleteProperty(entry, 'dependencies');
}

/** A tree read from `node_modules` alone says neither where a package came from nor, for a
 * substitute, what the real one depends on. */
async function fillBareEntries(
  npm: Npm,
  lock: Lockfile,
  placed: readonly ArboristNode[],
): Promise<boolean> {
  const bare = placed.filter(({ resolved, isLink }) => !resolved && !isLink);
  const filled = await Promise.all(
    bare.map(async (node) => {
      const { location, packageName, version, optional } = node;
      const manifest = await npm.manifest(packageName, version).catch((error) => {
        if (!optional) throw error;
      });
      // npm asks for none. It can stay where it is.
      if (!manifest) return false;
      lock.packages[location] = {
        ...lockEntry(manifest, location),
        ...{ resolved: manifest._resolved!, integrity: manifest._integrity },
      };
      return true;
    }),
  );
  return filled.includes(true);
}

/** Entries of what is bundled in the tarballs, as npm finds it once they are unpacked: their paths. */
async function addBundled(
  npm: Npm,
  lock: Lockfile,
  placed: readonly ArboristNode[],
  files: ReadonlyMap<string, Readonly<Record<string, Uint8Array>>>,
  before: ReadonlySet<string>,
): Promise<readonly string[]> {
  const added: string[] = [];
  for (const { location } of placed) {
    if (!lock.packages[location]!.bundleDependencies) continue;
    for (const [file, bytes] of Object.entries(files.get(location) ?? {})) {
      const inside = BUNDLED_MANIFEST.exec(file)?.[1];
      if (inside === undefined) continue;
      const path = `${location}/${inside}`;
      const own = parseManifest(bytes);
      if (!own) continue;
      const manifest = await npm.normalize(own);
      const there = lock.packages[path];
      if (there?.version === manifest.version) continue;
      // Its bundler asks for another version, and npm has put that one there.
      if (there && !there.inBundle && before.has(path)) continue;
      lock.packages[path] = { ...lockEntry(manifest, path), inBundle: true };
      added.push(path);
    }
  }
  return added;
}

/** One that is no package.json makes its directory no package, as for npm. */
function parseManifest(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

const BUNDLED_MANIFEST =
  /^((?:node_modules\/(?:@[^/]+\/)?[^/.@][^/]*\/)*node_modules\/(?:@[^/]+\/)?[^/.@][^/]*)\/package\.json$/;

/** Arborist keeps of it what npm's lock has. */
function lockEntry(manifest: Readonly<Record<string, unknown>>, path: string): Entry {
  const { name, _id, _resolved, _integrity, _from, dist, ...entry } = manifest;
  return { ...entry, ...(name === lockfilePathBareName(path) ? {} : { name }) } as Entry;
}
