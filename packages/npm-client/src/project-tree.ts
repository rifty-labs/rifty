/** npm over one project and rifty's registry client: the tree of an install, or whether a lock has it. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { createMemoryFs, joinPath } from '@riftydev/vfs/internal';
import { type Npm, type NpmHost, createNpm } from './ideal-tree.ts';
import {
  type Downloads,
  type Dropped,
  type InstallPackages,
  type Omissions,
  type PackagePolicy,
  aliasOf,
  askedOnlyBy,
  installPackages,
  isSubstituted,
  omissionOf,
  recordIntegrity,
  refusedPackages,
  warnLeftOut,
  warnNativeOnly,
  warnThreaded,
} from './install-packages.ts';
import {
  type InstallTree,
  type PriorTree,
  answersAlone,
  placedPackages,
  resolveInstallTree,
} from './install-tree.ts';
import { holds } from './installed-tree-cleanup.ts';
import { type NormalizedInstallRequest, refusesScripts } from './installer-request.ts';
import type { InstallOptions, InstallResolution } from './installer.ts';
import { admittedPackument, assertAdmitted, isOutOfReach } from './internal/shadow/admission.ts';
import type { Lockfile } from './linker.ts';
import { assertNativeSupported } from './native-gate.ts';
import { namesPackage, replacements, withNpmOverrides } from './overrides.ts';
import { KeyNotSentError, type Packument, type VersionManifest } from './registry.ts';
import { Semaphore } from './utils/semaphore.ts';
import type { WasmBinding } from './wasm-bindings.ts';

const PACKUMENT_CONCURRENCY = 8;
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

interface PlacedBinding extends WasmBinding {
  readonly of: string;
  readonly location: string;
}

export interface ResolvedProject extends InstallPackages {
  /** Lock paths only rifty asks for: its own twins, and what only they and its picks need off disk. */
  readonly ownPaths: readonly string[];
  /** The WebAssembly builds that are there, each with the `name@version` that runs on it. */
  readonly bindings: readonly PlacedBinding[];
  /** Those npm does not have, `name@version`. */
  readonly absentBuilds: readonly string[];
  readonly tree: InstallTree;
  readonly npm: Npm;
  /** Whether the lock alone said everything. */
  readonly resolution: InstallResolution;
}

export interface ProjectTree {
  resolve(prior: PriorTree, downloads: Downloads, add: boolean): Promise<ResolvedProject>;
  /** Whether npm would keep this lock's tree without asking the registry. */
  keeps(lock: Lockfile): Promise<boolean>;
  /** The packages to download when a lock alone answers the project's request, else null. */
  covers(lock: Lockfile): Promise<readonly string[] | null>;
}

export function openProject({
  manifest,
  opts,
  dependencies,
  optionalDependencies,
}: NormalizedInstallRequest): ProjectTree {
  const policy: PackagePolicy = {
    runtimeTier: opts.runtimeTier,
    refusesScripts: refusesScripts(opts),
    keepsOriginal: (name) => namesPackage(opts.overrides, name),
    refused: new Map(),
  };
  const forNpm = withNpmOverrides(manifest, opts.overrides);
  const gateless = replacements(opts.overrides);
  const npmOver = (
    packument: (name: string) => Promise<Packument>,
    {
      onUnread,
      onManifest,
    }: Pick<NpmHost, 'onManifest'> & {
      readonly onUnread?: (name: string, error: unknown) => void;
    } = {},
  ) => {
    const read = async (name: string, wanted: string) => {
      const isOriginal = policy.keepsOriginal(name);
      if (!isOriginal) assertAdmitted(name, wanted, opts.runtimeTier);
      const found = await packument(name);
      if (gateless.has(name)) return forAnyPlatform(found);
      return isOriginal ? found : admittedPackument(found, opts.runtimeTier);
    };
    return createNpm({
      ...{ cwd: opts.cwd, manifest: JSON.stringify(forNpm) },
      vfs: opts.foreignTree ? createMemoryFs().vfs : opts.vfs,
      canStay: (at, name, version) =>
        name !== at || policy.keepsOriginal(at) || !isOutOfReach(at, version, opts.runtimeTier),
      // Only read back into a lock npm writes; the registry client has the real one.
      registry: 'https://registry.npmjs.org/',
      packument: (name, wanted) =>
        read(name, wanted).catch((error) => {
          onUnread?.(name, error);
          throw error;
        }),
      ...(onManifest && { onManifest }),
      ...(opts.npmOptions && { options: opts.npmOptions }),
      ...(opts.frozenLockfile && { save: false }),
      warn: (heading, text) => {
        for (const line of text.split('\n')) opts.onWarning?.(`${heading} ${line}`.trim());
      },
    });
  };
  /** npm that has nothing but the lock. */
  const alone = () => {
    let asked = false;
    const npm = npmOver(async (name) => {
      asked = true;
      throw new Error(`${name} is not in the lock`);
    });
    return { npm, asked: () => asked };
  };
  return {
    async resolve(prior, downloads, add) {
      let resolution: InstallResolution = prior.lock ? 'lockfile' : 'metadata';
      const load = packuments(opts);
      const requests = { ...optionalDependencies, ...dependencies };
      const isAdmitted = (name: string, spec: string) => {
        try {
          assertAdmitted(name, spec, opts.runtimeTier);
          return true;
        } catch {
          return false; // told once Arborist asks for it
        }
      };
      const readAhead = (wanted: Readonly<Record<string, string>>) => {
        for (const [at, name, spec] of registryRequests(wanted)) {
          if (isPinned(prior, at) || namesPackage(opts.overrides, name)) continue;
          if (isAdmitted(name, spec)) void load(name);
        }
      };
      // One of them may be a member's name, which no registry is asked for.
      if (!manifest.workspaces) readAhead(requests);
      const unread = new Map<string, unknown>();
      const npm = npmOver(
        (name) => {
          resolution = 'metadata';
          return load(name);
        },
        {
          onUnread: (name, error) => unread.set(name, error),
          onManifest: ({ peerDependencies, ...manifest }) =>
            readAhead(
              dependenciesOf(
                opts.npmOptions?.legacyPeerDeps ? manifest : { ...manifest, peerDependencies },
              ),
            ),
        },
      );
      let refused: Dropped = new Map();
      const { updateNames = [], uninstall } = opts;
      const named = updateNames.filter((name) => requests[name] !== undefined);
      const tree = await resolveInstallTree(
        npm,
        policy,
        prior,
        {
          ...(add && { add: named.map((name) => `${name}@${requests[name]}`) }),
          ...(uninstall && { uninstall }),
        },
        async (root, leaveOut) => {
          const now = refusedPackages(root, policy, npm);
          refused = new Map([...refused, ...now]);
          if (now.size > 0) leaveOut();
          const wanted = placedPackages(root).filter(
            (node) => !node.isLink && !isSubstituted(node, policy),
          );
          const files = new Map<string, Readonly<Record<string, Uint8Array>>>();
          for (const node of wanted) void downloads.start(node);
          for (const node of wanted) {
            // Its failure is told where the packages are settled.
            const got = await downloads.start(node).catch(() => undefined);
            if (got) files.set(node.location, got.files);
          }
          return files;
        },
      ).catch(explainNative);
      // Those a bundled package needs have not been asked about.
      refused = new Map([...refused, ...refusedPackages(tree.root, policy, npm)]);
      if (refused.size > 0) tree.leaveOut();
      for (const lock of new Set([tree.lockfile, tree.saved]))
        restoreRequests(lock, manifest, forNpm);
      const packages = await installPackages(tree, refused, policy, npm, downloads, {
        ...{ signal: opts.signal, hasRegistry: opts.registry !== undefined },
        originOf({ location, integrity }) {
          const isLocked = prior.lock?.packages[location]?.integrity === integrity;
          return prior.lock && isLocked ? (add ? 'project' : 'eddy') : null;
        },
        isInstalled: async ({ location, packageName: name, version }) =>
          !(opts.replacesTree || prior.frozen) &&
          holds(opts.vfs, joinPath(opts.cwd, location), { name, version }),
      });
      copyIntegrity(tree);
      const omissions = { dropped: packages.dropped, unread };
      // npm with the key would have what the command names, and save it.
      for (const name of named) {
        const edge = tree.root.edgesOut.get(name);
        const error = edge && omissionOf(edge, omissions);
        if (error instanceof KeyNotSentError) throw error;
      }
      warnLeftOut(tree, policy, omissions, opts.onWarning);
      const { bindings, absentBuilds } = await placedBindings(
        ...([tree, npm, omissions, opts.onWarning] as const),
      );
      warnThreaded(tree, policy, opts.onWarning);
      warnNativeOnly(tree, policy, packages, opts.onWarning);
      const { inventory } = tree.root;
      // Another version than the lock's: rifty's pick, not the project's (ADR-0665).
      const picked = placedPackages(tree.root).filter((node) => {
        const pin = prior.lock?.packages[node.location];
        return isSubstituted(node, policy) && pin !== undefined && pin.version !== node.version;
      });
      const twins = [...packages.ownTwins].flatMap((path) => inventory.get(path) ?? []);
      const ownPaths = [...packages.ownTwins, ...askedOnlyBy(tree.root, [...twins, ...picked])];
      return { ...packages, ownPaths, bindings, absentBuilds, tree, npm, resolution };
    },
    async keeps(lock) {
      const { npm, asked } = alone();
      await answersAlone(npm, policy, lock).catch((error) => {
        if (!asked()) throw error;
      });
      return !asked();
    },
    async covers(lock) {
      const { npm, asked } = alone();
      const own = { ...policy, refused: new Map() };
      const nothing = async () => new Map<string, never>();
      const tree = await resolveInstallTree(npm, own, { lock, record: null }, {}, nothing).catch(
        (error) => {
          if (!asked()) throw error;
        },
      );
      if (!tree || asked()) return null;
      const { root } = tree;
      if (refusedPackages(root, own, npm).size > 0) tree.leaveOut();
      return placedPackages(root)
        .filter((node) => !node.isLink && !isSubstituted(node, own))
        .map(({ location }) => location);
    },
  };
}

/** Of a registry that gives none: both locks tell what the tarball had. */
function copyIntegrity({ lockfile, saved }: InstallTree): void {
  for (const path of Object.keys(saved.packages)) {
    const integrity = lockfile.packages[path]?.integrity;
    if (integrity) recordIntegrity(saved, path, integrity);
  }
}

/** Those npm could give; the rest are told by name, as their packages will not load. */
async function placedBindings(
  { root, bindings, unbound, absent }: InstallTree,
  npm: Npm,
  omissions: Omissions,
  onWarning: InstallOptions['onWarning'],
): Promise<Pick<ResolvedProject, 'bindings' | 'absentBuilds'>> {
  const there: PlacedBinding[] = [];
  const absentBuilds = new Set<string>();
  for (const [path, { name, version }] of bindings) {
    const node = root.inventory.get(path);
    if (!node || node.inert) continue;
    const of = `${node.packageName}@${node.version}`;
    const edge = node.edgesOut.get(name);
    if (edge?.to && !edge.to.inert) {
      there.push({ name, version: edge.to.version, of, location: edge.to.location });
      continue;
    }
    const failure = unbound ?? (edge?.to && omissionOf(edge, omissions));
    const id = `${name}@${version}`;
    const unread = absent?.has(id)
      ? undefined
      : await npm.manifest(name, version).then(
          () => undefined,
          (error) => error,
        );
    // Without its key npm says 404 of what it has.
    const isAbsent =
      absent?.has(id) ||
      unread?.code === 'ETARGET' ||
      (!(unread instanceof KeyNotSentError) && /\b404\b/.test(String(unread ?? '')));
    if (isAbsent) absentBuilds.add(id);
    const cause = unread ?? failure ?? 'npm cannot give all it needs';
    const why = `${id} could not be installed (${cause instanceof Error ? cause.message : cause})`;
    onWarning?.(
      `${of} declares a WebAssembly build, and ${isAbsent ? `npm has no ${id}` : why}: loading it fails here`,
    );
  }
  return { bindings: there, absentBuilds: [...absentBuilds] };
}

/** What Arborist will ask the registry for once it places this version. */
function dependenciesOf(
  manifest: Partial<VersionManifest> & { readonly bundleDependencies?: readonly string[] },
): Readonly<Record<string, string>> {
  const { dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta } = manifest;
  const peers = Object.entries(peerDependencies ?? {}).filter(
    ([name]) => !peerDependenciesMeta?.[name]?.optional,
  );
  const wanted = { ...Object.fromEntries(peers), ...optionalDependencies, ...dependencies };
  for (const name of manifest.bundleDependencies ?? []) Reflect.deleteProperty(wanted, name);
  return wanted;
}

/** Where each request goes, and the registry's name and range of it; no other kind of spec. */
function registryRequests(wanted: Readonly<Record<string, string>>) {
  return Object.entries(wanted).flatMap(([at, spec]): [string, string, string][] => {
    const alias = aliasOf(spec);
    if (alias) return [[at, ...alias]];
    return /[:/]/.test(spec) ? [] : [[at, at, spec]];
  });
}

const isPinned = ({ lock }: PriorTree, at: string) =>
  lock?.packages[`node_modules/${at}`] !== undefined;

function forAnyPlatform(packument: Packument): Packument {
  const versions = Object.entries(packument.versions).map(([version, manifest]) => {
    const { cpu, os, libc, ...rest } = manifest as VersionManifest & { readonly libc?: unknown };
    return [version, rest] as const;
  });
  return { ...packument, versions: Object.fromEntries(versions) };
}

/** Each packument once, a few at a time. */
function packuments({ registry, signal, packumentCache = new Map() }: InstallOptions) {
  const slots = new Semaphore(PACKUMENT_CONCURRENCY);
  const started = new Map<string, Promise<Packument>>();
  return (name: string): Promise<Packument> => {
    const cached = packumentCache.get(name);
    if (cached) return Promise.resolve(cached);
    let request = started.get(name);
    if (request === undefined) {
      request = slots.run(async () => {
        if (registry === undefined)
          throw new NotImplementedError(
            'npm-client.registry.packument',
            `registry unavailable for ${name}; required packument is not cached`,
          );
        const packument = await registry.getPackument(name, signal === undefined ? {} : { signal });
        packumentCache.set(name, packument);
        return packument;
      });
      started.set(name, request);
      // Whoever needs it awaits it; until then a failure is not an unhandled one.
      void request.catch(() => {});
    }
    return request;
  };
}

/** A native package npm refuses for its `cpu` is what rifty has to explain. */
function explainNative(error: unknown): never {
  const { code, pkgid, required } = error as {
    readonly code?: unknown;
    readonly pkgid?: string;
    readonly required?: { readonly cpu?: string[]; readonly os?: string[] };
  };
  if (code === 'EBADPLATFORM' && pkgid && required) {
    const at = pkgid.lastIndexOf('@');
    assertNativeSupported(pkgid.slice(0, at), pkgid.slice(at + 1), required);
  }
  throw error;
}

/** The lock's root is the project's own package.json, not what rifty gave npm in its place. */
function restoreRequests(
  lock: Lockfile,
  manifest: Readonly<Record<string, unknown>>,
  given: Readonly<Record<string, unknown>>,
): void {
  const root = lock.packages[''];
  for (const section of SECTIONS) {
    const [own, npms] = [manifest[section], given[section]] as (
      | Record<string, string>
      | undefined
    )[];
    if (!root?.[section] || own === npms) continue;
    for (const name of Object.keys(root[section]))
      if (own?.[name] !== undefined) root[section][name] = own[name];
  }
}
