/**
 * What an install puts where (ADR-0665). npm's Arborist places every package. The twins rifty adds
 * for packages that need native code are written into the lock Arborist reads next, so npm places
 * them too, beside the tree it has. What came inside tarballs is put in last.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type {
  BuiltinShadowSubstitutionRecipe,
  ShadowRuntimeTier,
} from '@riftydev/shadow-registry/internal';
import { assertInSync } from './frozen-lockfile.ts';
import type { IdealTreeRequest, Npm } from './ideal-tree.ts';
import type { ArboristEdge, ArboristNode } from './internal/arborist/arborist-types.ts';
import { isOutOfReach, isProven, substitutionRecipe } from './internal/shadow/admission.ts';
import { assertRegistryShadowProjection } from './internal/shadow/registry-projection.ts';
import { companionError } from './internal/shadow/substitution.ts';
import type { Lockfile, LockfileEntry } from './linker.ts';
import {
  isInTarball,
  lockfilePathBareName,
  pinnedEntryForParent,
  placesBelow,
} from './lockfile-lookup.ts';
import type { VersionManifest } from './registry.ts';
import { companionRequestsFor } from './shadow-shims.ts';
import { type WasmBinding, unlistedWasmBindings } from './wasm-bindings.ts';

/** Twins by the path of the package they stand beside. npm knows nothing of these edges. */
export type TwinEdges = ReadonlyMap<string, Readonly<Record<string, string>>>;

export interface InstallTree {
  readonly root: ArboristNode;
  /** npm's lock of the tree, the twins and the bindings in it, their edges not. */
  readonly lockfile: Lockfile;
  /** package-lock.json: the bindings and what only they need are not the project's. */
  readonly saved: Lockfile;
  /** The WebAssembly builds rifty adds, by the path of the package each belongs to. */
  readonly bindings: ReadonlyMap<string, WasmBinding>;
  /** Of them, `name@version`, those npm need not be asked for: it has them not. */
  readonly absent?: ReadonlySet<string>;
  /** Why the tree could not be made with them. */
  readonly unbound?: unknown;
  /** Paths that got their archive URL from rifty: npm's tree has none there. */
  readonly filled: readonly string[];
  readonly twins: TwinEdges;
  /** Paths the lock has and rifty leaves out: `leaveOutReplaced`. */
  readonly leftOut: ReadonlySet<string>;
  /** Again, once a package that needed some of the rest is gone; the paths that go with it. */
  leaveOut(): readonly string[];
}

/** The lock an install starts from, and npm's record of `node_modules`. */
export interface PriorTree {
  readonly lock: Lockfile | null;
  readonly record: Lockfile | null;
  /** Builds, `name@version`, the install before found npm without. */
  readonly absentBuilds?: ReadonlySet<string>;
  /** `node_modules` is another project's. */
  readonly isForeign?: boolean;
  /** `npm ci`: a tree the lock does not have is refused. */
  readonly frozen?: boolean;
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
  // Its bundler need not ask for a package that is in its tarball.
  return ownPlaces(root).filter((node) => node.resolved || !node.package.inBundle);
}

/** The directories `workspaces` names. */
export const membersOf = (root: ArboristNode): readonly string[] =>
  [...root.edgesOut.values()].flatMap(({ type, to }) =>
    type === 'workspace' && to ? [to.target.location] : [],
  );

const ownPlaces = (root: ArboristNode): readonly ArboristNode[] => {
  const nodes = [...root.inventory.values()];
  const links = nodes.filter(({ isLink }) => isLink);
  const isPlace = placesBelow(links.map(({ target }) => target.location));
  return nodes.filter(
    (node) =>
      isPlace(node.location) && !node.inert && !node.inDepBundle && !isDirectoryLinkedTo(node),
  );
};

/** A directory that was there: no registry gave it, and nobody asks for it but through a link. */
const isDirectoryLinkedTo = (node: ArboristNode): boolean =>
  !node.isLink &&
  node.linksIn.size > 0 &&
  !node.resolved &&
  !node.integrity &&
  !(node.location.startsWith('node_modules/') && node.edgesIn.size > 0);

/**
 * The finished tree. `filesOf` is asked for the tarballs once every twin is placed: what is bundled
 * in them can still change the tree.
 */
export async function resolveInstallTree(
  npm: Npm,
  policy: TreePolicy,
  prior: PriorTree,
  request: IdealTreeRequest,
  filesOf: FilesOf,
): Promise<InstallTree> {
  const asked = new Set(request.add?.map((spec) => spec.slice(0, spec.indexOf('@', 1))));
  const from = prior.frozen ? 'frozen lock' : 'lock';
  const lock = prior.lock && textWithTwins(policy, prior.lock, asked, from);
  let record: string | undefined;
  try {
    record = prior.record ? textWithTwins(policy, prior.record, asked, 'record').text : undefined;
  } catch {
    // Damaged: npm reads the file itself, and does without it.
  }
  let root = await npm.idealTree(
    { lock: lock?.text ?? null, ...(record && { record }) },
    { ...request, ...(lock && { changed: lock.changed }) },
  );
  if (prior.frozen) assertInSync(await npm.lockedTree(lock!.text), root);
  const read = root.meta.commit() as Lockfile;
  const bare = await fillBareEntries(npm, read, ownPlaces(root), prior.frozen);
  if (bare.length > 0)
    root = await npm.idealTree({ lock: JSON.stringify(read) }, { changed: bare });
  const locked = prior.frozen ? read.packages : {};
  const first = await settled(npm, policy, root, locked, prior.frozen, filesOf);
  const { tree } = first;
  const filled = [...bare, ...tree.filled];
  const bindings = unlistedBindings(first, policy);
  const there = (prior.isForeign ? undefined : prior.record?.packages) ?? {};
  // A link has no version, and no build either.
  const isSame = first.placed.every(
    ({ location, version, inert, isLink }) =>
      inert || isLink || there[location]?.version === version,
  );
  // Another tree asks again: npm may have them by now.
  const absent = (isSame && prior.absentBuilds) || new Set<string>();
  const wanted = new Map(
    [...bindings].filter(([, { name, version }]) => !absent.has(`${name}@${version}`)),
  );
  if (wanted.size === 0) return { ...tree, filled, bindings, absent };
  try {
    const known = recordedBindings(tree.lockfile, wanted, there);
    const packages = known ?? withEdges(tree.lockfile.packages, wanted);
    const { text, changed } = textWithTwins(
      policy,
      { ...tree.lockfile, packages },
      undefined,
      from,
    );
    let next: ArboristNode;
    if (known) {
      next = await npm.lockedTree(text);
      for (const node of next.inventory.values()) node.inert = first.npms.has(node.location);
    } else {
      const held = first.placed.map(({ location }) => location);
      next = await npm.idealTree(
        { lock: text },
        { held, isOwn: true, changed: [...changed, ...wanted.keys()] },
      );
    }
    const pins = withEdges(locked, wanted);
    const { tree: whole } = await settled(npm, policy, next, pins, prior.frozen, filesOf);
    restoreOptional(whole.lockfile, tree.lockfile, wanted);
    filled.push(...whole.filled);
    return { ...whole, saved: tree.lockfile, filled, bindings, absent };
  } catch (error) {
    // The project installs without them, as npm has it.
    return { ...tree, filled, bindings, absent, unbound: error };
  }
}

type FilesOf = (
  root: ArboristNode,
  leaveOut: InstallTree['leaveOut'],
) => Promise<ReadonlyMap<string, Readonly<Record<string, Uint8Array>>>>;

interface Settled {
  readonly tree: InstallTree;
  readonly placed: readonly ArboristNode[];
  readonly files: Awaited<ReturnType<FilesOf>>;
  /** Paths npm itself installs nothing at. */
  readonly npms: ReadonlySet<string>;
}

/** Reads the lock with npm until every twin has its place. */
async function settled(
  npm: Npm,
  policy: TreePolicy,
  start: ArboristNode,
  locked: Lockfile['packages'],
  frozen: boolean | undefined,
  filesOf: FilesOf,
): Promise<Settled> {
  let root = start;
  const given = new Set<string>();
  const filled: string[] = [];
  for (;;) {
    const lock = root.meta.commit() as Lockfile;
    const placed = ownPlaces(root);
    // What only a package for another platform needed, a twin may need too.
    const bare = await fillBareEntries(npm, lock, placed, frozen);
    filled.push(...bare);
    const isMoved = holdLocked(locked, lock, root, policy);
    const optional = new Set(
      placed.filter((node) => node.optional).map(({ location }) => location),
    );
    const { twins, missing } = addTwins(
      ...([lock, policy] as const),
      placed.map(({ location }) => location),
      // `npm ci` does not go on without what the lock pins.
      frozen ? new Set() : optional,
    );
    const checked = await Promise.allSettled(missing.map((twin) => assertTwin(npm, twin)));
    // Answers come in any order; npm names the first package that fails.
    checked.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') return;
      const { at, of, name, recipe } = missing[index]!;
      if (!recipe) throw companionError(of, missing[index]!, outcome.reason);
      if (!optional.has(at)) throw outcome.reason;
      policy.refused.set(of, outcome.reason);
      removeEdges(lock.packages[at]!, { [name]: '' });
    });
    // A twin the project had anyway needs its edge in the tree too, not in the text alone.
    const isLinked = placed.every(({ location, edgesOut }) =>
      Object.keys(twins.get(location) ?? {}).every((name) => edgesOut.has(name)),
    );
    const isPlaced = missing.length === 0 && bare.length === 0 && !isMoved && isLinked;
    if (isPlaced) {
      const leftOut = new Set<string>();
      const inert = [...root.inventory.values()].filter((node) => node.inert);
      const npms = new Set(inert.map(({ location }) => location));
      let tree: ArboristNode = root;
      const leaveOut = () => {
        const paths = leaveOutReplaced(tree, twins, policy).map(({ location }) => location);
        for (const path of paths) leftOut.add(path);
        return paths;
      };
      leaveOut();
      const files = await filesOf(root, leaveOut);
      const { root: last, lockfile } = await finished(npm, root, lock, twins, files, npms);
      if (last !== root) {
        // What is bundled needs packages too: all but npm's own marks is counted again.
        tree = last;
        leftOut.clear();
        leaveOut();
      }
      const own = { saved: lockfile, filled, bindings: new Map() };
      return {
        ...{ tree: { root: last, lockfile, twins, leftOut, leaveOut, ...own } },
        ...{ placed, files, npms },
      };
    }
    const text = JSON.stringify(lock);
    if (given.has(text))
      throw new NotImplementedError(
        'npm-client.twin-placement',
        `npm does not keep what ${[...twins.keys()].join(', ')} runs on`,
      );
    given.add(text);
    const held = placed.map(({ location }) => location);
    root = await npm.idealTree(
      { lock: text },
      { held, changed: [...bare, ...missing.map(({ at }) => at)] },
    );
  }
}

/** What the packages in place declare in their own package.json and the tree does without. */
function unlistedBindings(
  { tree: { lockfile }, placed, files }: Settled,
  { runtimeTier }: TreePolicy,
): Map<string, WasmBinding> {
  const bindings = new Map<string, WasmBinding>();
  for (const { location, inert, packageName: name, version } of placed) {
    const text = files.get(location)?.['package.json'];
    const manifest = !inert && text && parseManifest(text);
    // What a tarball brings may stand in a package's place.
    if (!manifest || !lockfile.packages[location]) continue;
    const declared = unlistedWasmBindings({ name, version }, manifest, runtimeTier);
    const isThere = ({ name, version }: WasmBinding) =>
      pinnedEntryForParent(lockfile, name, location)?.entry.version === version;
    // The project may name one itself: any runs here.
    if (declared[0] && !declared.some(isThere)) bindings.set(location, declared[0]);
  }
  return bindings;
}

/** As if each package listed its binding: npm does without an optional one it cannot have. */
function withEdges(
  packages: Lockfile['packages'],
  bindings: InstallTree['bindings'],
): Lockfile['packages'] {
  const wider = { ...packages };
  for (const [path, { name, version }] of bindings) {
    const entry = wider[path];
    if (!entry) continue;
    const optionalDependencies = { ...entry.optionalDependencies, [name]: version };
    wider[path] = { ...entry, optionalDependencies };
  }
  return wider;
}

/**
 * The lock's packages with the bindings and all they need where `node_modules` has them, by its
 * record; npm has nothing to look for then. Null: one is not there, or this lock leaves it no place.
 */
function recordedBindings(
  lock: Lockfile,
  bindings: InstallTree['bindings'],
  there: Lockfile['packages'],
): Lockfile['packages'] | null {
  const packages = withEdges(lock.packages, bindings);
  const needs = [...bindings].map(([from, { name }]) => ({ from, name, isOptional: false }));
  const found = needs.map(() => '');
  for (const [index, { from, name, isOptional }] of needs.entries()) {
    const pin = pinnedEntryForParent({ packages: there }, name, from);
    if (!pin && !isOptional) return null;
    if (!pin) continue;
    const { installPath, entry } = pin;
    found[index] = installPath;
    const own = packages[installPath];
    if (own?.version === entry.version) continue;
    if (own) return null;
    // Nobody else's here: the project can do without.
    packages[installPath] = { ...entry, optional: true };
    const {
      dependencies,
      optionalDependencies = {},
      peerDependencies,
      peerDependenciesMeta,
    } = entry;
    const peers = Object.keys(peerDependencies ?? {}).filter(
      (need) => !peerDependenciesMeta?.[need]?.optional,
    );
    for (const need of new Set([
      ...peers,
      ...Object.keys({ ...dependencies, ...optionalDependencies }),
    ]))
      needs.push({ from: installPath, name: need, isOptional: need in optionalDependencies });
  }
  const isFound = needs.every(
    ({ from, name }, index) =>
      !found[index] || pinnedEntryForParent({ packages }, name, from)?.installPath === found[index],
  );
  const isRight = [...bindings].every(
    ([from, { name, version }]) =>
      pinnedEntryForParent({ packages }, name, from)?.entry.version === version,
  );
  return isFound && isRight ? packages : null;
}

/** The record of `node_modules` says what each package lists by itself. */
function restoreOptional(
  { packages }: Lockfile,
  saved: Lockfile,
  bindings: InstallTree['bindings'],
): void {
  for (const path of bindings.keys()) {
    const listed = saved.packages[path]?.optionalDependencies;
    if (packages[path] && listed) packages[path].optionalDependencies = listed;
    else if (packages[path]) Reflect.deleteProperty(packages[path], 'optionalDependencies');
  }
}

/**
 * Marks `inert` what npm's lock has and nothing here runs: what only a replaced package needs, and
 * what a recipe omits of a twin nobody else asks for. All else in the tree stays with what it needs.
 */
function leaveOutReplaced(
  root: ArboristNode,
  twins: TwinEdges,
  policy: TreePolicy,
): readonly ArboristNode[] {
  /** What is needed, and which optional packages it does without. */
  const needed = new Map<ArboristNode, ReadonlySet<string>>();
  const spare = new Set<ArboristNode>();
  const need = (first: ArboristNode) => {
    const queue: [ArboristNode, ReadonlySet<string>][] = [[first, NOTHING]];
    for (const [node, omitted] of queue) {
      const before = needed.get(node);
      // A dependent of its own wants it whole; what a recipe asks for besides changes nothing.
      if (before && (before.size === 0 || omitted.size > 0)) continue;
      needed.set(node, omitted);
      const { location, packageName, version } = node;
      const own = twins.get(location) ?? {};
      // Only one with its twin is replaced: a copy a tarball brings runs as it is.
      const recipe =
        twins.has(location) && recipeOf(location, { name: packageName, version }, policy);
      for (const [name, to] of requestsOf(node)) {
        const isTwin = name in own;
        if (omitted.has(name) || (recipe && !isTwin)) spare.add(to);
        else queue.push([to, isTwin && recipe ? omittedBy(recipe) : NOTHING]);
      }
    }
  };
  for (let next: ArboristNode | undefined = root; next; ) {
    need(next);
    const left = new Set([...spare].filter((node) => !needed.has(node)));
    for (const node of left)
      for (const [, to] of requestsOf(node)) if (!needed.has(to)) left.add(to);
    // npm keeps some that nobody asks for: `extraneous`, or there for an optional peer.
    next = [...root.inventory.values()].find(
      (node) => !node.inert && !needed.has(node) && !left.has(node),
    );
    if (next) continue;
    for (const node of left) node.inert = true;
    return [...left];
  }
  return [];
}

/** What a package has npm install, by name; an optional peer is taken where it is. */
function requestsOf(node: ArboristNode): readonly (readonly [string, ArboristNode])[] {
  const { name, edgesOut, isLink, target } = node;
  if (isLink) return [[name, target]];
  return [...edgesOut.values()].flatMap(({ name, type, to }) =>
    to && !to.inert && type !== 'peerOptional' ? [[name, to] as const] : [],
  );
}

const NOTHING: ReadonlySet<string> = new Set();

const omittedBy = ({ acquisition }: BuiltinShadowSubstitutionRecipe): ReadonlySet<string> =>
  new Set(
    acquisition.kind === 'registry'
      ? (acquisition.leftOut ??
          Object.keys(acquisition.dependencyProjection?.omittedOptionalDependencies ?? {}))
      : [],
  );

/** What came in the tarballs has the last word: npm resolves nothing more once it has unpacked them. */
async function finished(
  npm: Npm,
  ideal: ArboristNode,
  idealLock: Lockfile,
  twins: TwinEdges,
  files: ReadonlyMap<string, Readonly<Record<string, Uint8Array>>>,
  inert: ReadonlySet<string>,
): Promise<Pick<InstallTree, 'root' | 'lockfile'>> {
  let [root, lock] = [ideal, idealLock];
  const bundlers = await addBundled(npm, lock, ownPlaces(root), files);
  if (bundlers.size > 0) {
    root = await npm.lockedTree(npm.lockText(lock));
    const nodes = [...root.inventory.values()];
    // A lock has less than npm's own tree: not what is for another platform; whose nobody is, is of
    // every kind until somebody asks; `devOptional` is for the overlap alone.
    for (const node of nodes) {
      node.inert = inert.has(node.location);
      if (node.extraneous) node.dev = node.optional = node.peer = node.devOptional = true;
      else if (node.dev || node.optional) node.devOptional = false;
    }
    const unpacked = nodes.filter(({ location }) => bundlers.has(location));
    for (const node of unpacked) npm.flagBundled(node);
    removeShadowed(unpacked);
    lock = root.meta.commit() as Lockfile;
  }
  if (lock.lockfileVersion === 2)
    lock = { ...lock, packages: { ...lock.packages }, dependencies: forOlderNpms(root, twins) };
  for (const [path, edges] of twins)
    if (lock.packages[path]) removeEdges(lock.packages[path], edges);
  return { root, lockfile: JSON.parse(npm.lockText(lock)) as Lockfile };
}

/** npm's `dependencies` of version 2, without the edges to twins. */
function forOlderNpms(root: ArboristNode, twins: TwinEdges): object | undefined {
  const hidden = [...twins].flatMap(([path, names]) => {
    const edges = root.inventory.get(path)?.edgesOut as Map<string, ArboristEdge> | undefined;
    return edges ? [{ edges, before: [...edges], names: Object.keys(names) }] : [];
  });
  for (const { edges, names } of hidden) for (const name of names) edges.delete(name);
  try {
    const { dependencies } = root.meta.commit() as Lockfile;
    return dependencies;
  } finally {
    for (const { edges, before } of hidden) {
      edges.clear();
      for (const [name, edge] of before) edges.set(name, edge);
    }
  }
}

/** As npm's `#pruneBundledMetadeps`: what only bundled packages needed outside is in the tarball. */
function removeShadowed(bundlers: readonly ArboristNode[]): void {
  const shadowed = new Set<ArboristNode>();
  const add = (node: ArboristNode | null | undefined) => node && shadowed.add(node);
  for (const { parent, children } of bundlers)
    for (const name of children.keys()) add(parent?.resolve(name));
  for (const { edgesOut } of shadowed) for (const { to } of edgesOut.values()) add(to);
  for (let before = Number.NaN; before !== shadowed.size; ) {
    before = shadowed.size;
    for (const node of shadowed) {
      if (![...node.edgesIn].some(({ from }) => !shadowed.has(from))) continue;
      shadowed.delete(node);
      node.extraneous = false;
    }
  }
  for (const node of shadowed) node.root = null;
}

/** Reads a lock the way `resolveInstallTree` starts. */
export async function answersAlone(npm: Npm, policy: TreePolicy, lock: Lockfile): Promise<void> {
  const { text, changed } = textWithTwins(policy, lock);
  await npm.idealTree({ lock: text }, { changed });
}

/**
 * The lock with the edges to those twins it has: else npm drops them as nobody's. Where the only
 * substitute is for another version, npm picks again if its own lock or the user's request leads
 * there; a version rifty wrote into the project's lock, or any under `npm ci`, is refused, not moved.
 */
function textWithTwins(
  policy: TreePolicy,
  lock: Lockfile,
  asked: ReadonlySet<string> = new Set(),
  from: 'lock' | 'record' | 'frozen lock' = 'lock',
): {
  readonly text: string /** Who asks for a package that was taken out. */;
  readonly changed: readonly string[];
} {
  const entries = Object.entries(lock.packages).map(([path, entry]) => [path, { ...entry }]);
  const copy: Lockfile = { ...lock, packages: Object.fromEntries(entries) };
  for (const [path, entry] of Object.entries(copy.packages)) {
    const at = lockfilePathBareName(path);
    // Older rifty's own scheme: no address npm can ask.
    if (entry.resolved?.startsWith('rifty:')) Reflect.deleteProperty(entry, 'resolved');
    if (entry.link) continue;
    if (from === 'frozen lock' || isInTarball(copy, path) || (entry.name ?? at) !== at) continue;
    if (policy.keepsOriginal(at)) {
      // Pinned as a substitute: says nothing of what the override asks for.
      if (entry.riftyShadowRecipe) delete copy.packages[path];
      continue;
    }
    const isAsked = asked.has(at) && path === `node_modules/${at}`;
    if (from === 'lock' && entry.riftyShadowRecipe && !isAsked) continue;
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
  const gone = Object.keys(lock.packages).filter((path) => !copy.packages[path]);
  const names = new Set(gone.map(lockfilePathBareName));
  const changed = Object.entries(copy.packages).flatMap(([path, entry]) =>
    requestedNames(entry).some((name) => names.has(name)) ? [path] : [],
  );
  return { text: JSON.stringify(copy), changed };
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

function recipeOf(
  path: string,
  { name, version }: Pick<LockfileEntry, 'name' | 'version'>,
  policy: TreePolicy,
) {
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

const requestedNames = ({
  dependencies,
  devDependencies,
  optionalDependencies,
  peerDependencies,
}: LockfileEntry): readonly string[] =>
  Object.keys({
    ...dependencies,
    ...(devDependencies as object),
    ...optionalDependencies,
    ...peerDependencies,
  });

/** The paths filled. A tree read from `node_modules` alone says neither where a package came from nor, for a
 * substitute, what the real one depends on; a lock may leave the address out. */
async function fillBareEntries(
  npm: Npm,
  lock: Lockfile,
  placed: readonly ArboristNode[],
  frozen = false,
): Promise<readonly string[]> {
  const bare = placed.filter(({ resolved, isLink }) => !resolved && !isLink);
  const filled = await Promise.all(
    bare.map(async (node) => {
      const { location, packageName, version, optional } = node;
      const manifest = await npm.manifest(packageName, version).catch((error) => {
        if (!optional) throw error;
      });
      // npm asks for none. It can stay where it is.
      if (!manifest) return [];
      const entry = lock.packages[location];
      lock.packages[location] = {
        integrity: manifest._integrity,
        // One with an integrity is a lock's: what it says stands. So does all `npm ci` reads.
        ...((entry?.integrity || frozen) && entry ? entry : lockEntry(manifest, location)),
        resolved: manifest._resolved!,
      };
      return [location];
    }),
  );
  return filled.flat();
}

/**
 * `npm ci`: the packages npm took from the lock stay as the lock has them, at their places. Only the
 * address one lacks is added. Where npm moved one to make room for a twin, or for what a twin needs,
 * that goes beside whoever asks for it. True: npm has to read the lock again.
 */
function holdLocked(
  locked: Lockfile['packages'],
  lock: Lockfile,
  root: ArboristNode,
  policy: TreePolicy,
): boolean {
  let isMoved = false;
  for (const [path, entry] of Object.entries(locked)) {
    const now = lock.packages[path];
    if (now?.version === entry.version && now.name === entry.name) {
      const { resolved, integrity } = now;
      lock.packages[path] = {
        ...(resolved && { resolved }),
        ...(integrity && { integrity }),
        ...entry,
      };
      continue;
    }
    isMoved = true;
    lock.packages[path] = { ...entry };
    if (now === undefined) continue;
    for (const { name, from } of root.inventory.get(path)?.edgesIn ?? []) {
      const own = locked[from.location];
      if (!own || name in twinsOf(from.location, own, policy))
        lock.packages[`${from.location}/node_modules/${name}`] = now;
    }
  }
  return isMoved;
}

/**
 * Puts what is bundled in the tarballs in place of npm's guess, with all that was below it. Returns
 * the bundlers.
 */
async function addBundled(
  npm: Npm,
  { packages }: Lockfile,
  placed: readonly ArboristNode[],
  files: ReadonlyMap<string, Readonly<Record<string, Uint8Array>>>,
): Promise<ReadonlySet<string>> {
  const bundlers = new Set<string>();
  for (const { location } of placed) {
    if (!packages[location]?.bundleDependencies) continue;
    const carried = new Map<string, Record<string, unknown>>();
    for (const [file, bytes] of Object.entries(files.get(location) ?? {})) {
      const inside = BUNDLED_MANIFEST.exec(file)?.[1];
      const own = inside === undefined ? null : parseManifest(bytes);
      if (own) carried.set(`${location}/${inside}`, await npm.normalize(own));
    }
    if (carried.size === 0) continue;
    bundlers.add(location);
    for (const path of Object.keys(packages))
      if ([...carried.keys()].some((at) => path.startsWith(`${at}/node_modules/`)))
        delete packages[path];
    for (const [path, manifest] of carried)
      packages[path] = lockEntry({ ...manifest, inBundle: true, extraneous: true }, path);
  }
  return bundlers;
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
