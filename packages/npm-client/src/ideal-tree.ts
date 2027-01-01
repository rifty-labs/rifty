/**
 * The tree npm would install: npm 11.21.3's own Arborist decides which version of every package goes
 * where, over rifty's VFS and registry client (ADR-0665). It reads the project's package.json,
 * package-lock.json and `node_modules`, and writes nothing.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { VfsError, dirname, joinPath } from '@riftydev/vfs/internal';
import { packageIn } from './installed-tree-cleanup.ts';
import type { ArboristModules, ArboristNode, NpaSpec } from './internal/arborist/arborist-types.ts';
import createNpmArborist from './internal/arborist/generated/arborist.js';
import { lockfilePathBareName } from './lockfile-lookup.ts';
import type { Packument } from './registry.ts';
import { manifestIntegrity } from './tarball-integrity.ts';

export interface NpmHost {
  readonly vfs: Vfs;
  readonly cwd: string;
  /** package.json, where it is not what is on disk. */
  readonly manifest?: string;
  readonly registry: string;
  readonly options?: NpmTreeOptions;
  /** `npm ci` saves nothing: a wrong optional peer in its lock stays. */
  readonly save?: boolean;
  /** Of a version in `node_modules`: false makes it as if it were not there. */
  canStay(at: string, name: unknown, version: string): boolean;
  /** `wanted` is the version, range or tag asked for. */
  packument(name: string, wanted: string): Promise<Packument>;
  /** Of a package asked for by this name there is no manifest: the registry's error, npm's or ours. */
  onUnread?(name: string, error: unknown): void;
  /** Arborist has picked this one; it asks for its dependencies one after another. */
  onManifest?(manifest: Readonly<Record<string, unknown>>): void;
  /** npm's own warnings: `npm warn <heading> <text>`. */
  warn?(heading: string, text: string): void;
}

/** npm's own settings of how peers are placed. */
export interface NpmTreeOptions {
  /** Peers are nobody's dependencies: neither installed nor in conflict. */
  readonly legacyPeerDeps?: boolean;
  /** A conflict fails the install wherever it is, not only at the project itself. */
  readonly strictPeerDeps?: boolean;
  /** A conflict is passed over. */
  readonly force?: boolean;
}

/** Locks to read instead of what is on disk; null: as if there were none. */
export interface LockTexts {
  readonly lock: string | null;
  /** `node_modules/.package-lock.json`. */
  readonly record?: string;
}

export interface IdealTreeRequest {
  readonly add?: readonly string[];
  readonly uninstall?: readonly string[];
  /** Paths whose packages stay as the lock has them: another version goes below who asks for it. */
  readonly held?: readonly string[];
  /** Paths whose entries are not npm's own any more: a twin was added, or what one needs is gone. */
  readonly changed?: readonly string[];
  /** Of packages rifty adds: their conflicts are not the user's, neither told nor fatal. */
  readonly isOwn?: boolean;
}

export interface Npm {
  idealTree(locks: LockTexts, request?: IdealTreeRequest): Promise<ArboristNode>;
  /** The tree of a lock alone. */
  lockedTree(lock: string): Promise<ArboristNode>;
  /** What is below this node came in its tarball: works out who needs that. */
  flagBundled(bundler: ArboristNode): void;
  /** One version of a package, as npm reads its manifest. */
  manifest(name: string, version: string): Promise<NpmManifest>;
  /** From now on Arborist reads this version without those optional dependencies. */
  omitOptional(name: string, version: string, omitted: readonly string[]): void;
  /** A package.json, as npm reads it. */
  normalize(content: object): Promise<Record<string, unknown>>;
  /** The lock's text, as npm writes it. */
  lockText(lock: object): string;
  /** An optional package failed: marks it and all that goes with it `inert`, and names them. */
  dropOptional(node: ArboristNode): ReadonlySet<ArboristNode>;
  /** Its `engines`, `os`, `cpu` and `libc` let npm install it here, were it optional. */
  fits(node: ArboristNode): boolean;
}

type NpmManifest = Record<string, unknown> & {
  readonly _resolved?: string;
  readonly _integrity?: string;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
};

const NODE_VERSION = 'v24.16.0';
const NPM_VERSION = '11.21.3';
/** What npm checks `os`, `cpu` and `libc` against. */
const PLATFORM = { cpu: 'wasm32', os: 'linux', libc: 'glibc' } as const;

export function createNpm(host: NpmHost): Npm {
  const { cwd, registry } = host;
  const overlay = new Map<string, string | null>();
  if (host.manifest !== undefined) overlay.set(joinPath(cwd, 'package.json'), host.manifest);
  // TODO(backlog: npm-client/foreign-lockfiles)
  for (const name of ['npm-shrinkwrap.json', 'yarn.lock']) overlay.set(joinPath(cwd, name), null);
  const omitted = new Map<string, readonly string[]>();
  const manifestOf = (request: NpaSpec) =>
    registryManifest(npm, host, request).catch((error) => {
      host.onUnread?.((request.subSpec ?? request).name ?? '', error);
      throw error;
    });
  const trimmed = async (request: NpaSpec): Promise<NpmManifest> => {
    const manifest = await manifestOf(request);
    const names = omitted.get(manifest._id as string);
    if (names === undefined) return manifest;
    const { optionalDependencies, ...rest } = manifest;
    const kept = Object.entries(optionalDependencies ?? {}).filter(([dep]) => !names.includes(dep));
    return { ...rest, ...(kept.length > 0 && { optionalDependencies: Object.fromEntries(kept) }) };
  };
  const picked = async (request: NpaSpec) => {
    const manifest = await trimmed(request);
    host.onManifest?.(manifest);
    return manifest;
  };
  const warn = (heading: string, text: string) => void (isMuted || host.warn?.(heading, text));
  const npm = loadNpm({ ...host, warn }, overlay, picked);
  let isMuted = false;
  const arboristOver = (lock: string | null, isOwn = false) => {
    isMuted = isOwn;
    overlay.set(joinPath(cwd, 'package-lock.json'), lock);
    return new npm.Arborist({
      path: cwd,
      registry,
      nodeVersion: NODE_VERSION,
      npmVersion: NPM_VERSION,
      ...PLATFORM,
      save: host.save ?? true, // the CLI's own default; Arborist alone has none
      ...host.options,
      ...(isOwn && { strictPeerDeps: false }),
      packumentCache: new Map(), // pacote's; the registry client has its own
    });
  };
  return {
    lockedTree: (lock) => arboristOver(lock).loadVirtual(),
    flagBundled: (bundler) => npm.calcDepFlags(bundler, false),
    async idealTree({ lock, record }, { add, uninstall, held = [], changed = [], isOwn } = {}) {
      if (record !== undefined)
        overlay.set(joinPath(cwd, 'node_modules/.package-lock.json'), record);
      const arborist = arboristOver(lock, isOwn);
      const load = arborist.loadVirtual.bind(arborist);
      arborist.loadVirtual = async (options) => {
        const tree = await load(options);
        for (const node of held.map((path) => tree.inventory.get(path)))
          if (node) node.canReplaceWith = () => false;
        showChanged(tree, changed);
        return tree;
      };
      try {
        return await arborist.buildIdealTree({
          ...(add && { add: [...add] }),
          ...(uninstall && { rm: [...uninstall] }),
        });
      } catch (error) {
        throw explained(npm, error);
      }
    },
    manifest: (name, version) => manifestOf(npm.npa(`${name}@${version}`)),
    omitOptional: (name, version, names) => void omitted.set(`${name}@${version}`, names),
    normalize: (content) => normalized(npm, content),
    lockText: (lock) => npm.stringifyNicely(lock, npm.lockKeyOrder, 2),
    dropOptional(node) {
      const set = npm.optionalSet(node);
      for (const gone of set) gone.inert = true;
      return set;
    },
    fits({ package: pkg }) {
      // As Arborist's `#checkEngineAndPlatform`: whatever is thrown, a malformed field's TypeError too.
      try {
        npm.installChecks.checkEngine(pkg, NPM_VERSION, NODE_VERSION, false);
        npm.installChecks.checkPlatform(pkg, false, PLATFORM);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** npm's own modules over the host's files; `manifest` is pacote's. */
export function loadNpm(
  host: Pick<NpmHost, 'vfs' | 'cwd' | 'canStay' | 'warn'>,
  overlay: ReadonlyMap<string, string | null> = new Map(),
  manifest?: (request: NpaSpec) => Promise<NpmManifest>,
): ArboristModules {
  const files = fsPromises(host, overlay);
  const npm: ArboristModules = createNpmArborist(
    (id: string) => {
      if (id === 'fs/promises') return files;
      if (id === 'fs') return { readdir: withCallback(files.readdir), realpathSync: {} };
      if (id === 'pacote') return { manifest };
      const found = HOST[id];
      if (found === undefined) throw new Error(`npm's Arborist asks for ${id}`);
      return found;
    },
    hostProcess(host, (conflict) => npm.eresolve.explain(conflict, PLAIN, 2)),
  );
  return npm;
}

/**
 * From a lock npm looks for what is missing along the edges, and a link has none: it would not see
 * that a package below its target has got a twin. Until npm starts to place, the project has an edge to
 * each. To those alone: what a member's packages lack else, npm leaves alone, and so does `npm ci`.
 */
function showChanged(tree: ArboristNode, changed: readonly string[]): void {
  const edges = tree.edgesOut as Map<string, object>;
  const { assertRootOverrides } = tree;
  const shown = changed.flatMap((path) => {
    const to = tree.inventory.get(path);
    if (!to) return [];
    // npm detaches the edges of a project whose request it changes.
    const detach = () => void edges.delete(`\0${path}`);
    edges.set(`\0${path}`, { name: '', to, valid: true, detach });
    return [detach];
  });
  tree.assertRootOverrides = () => {
    for (const detach of shown) detach();
    tree.assertRootOverrides = assertRootOverrides;
    tree.assertRootOverrides();
  };
}

const HOST: Readonly<Record<string, unknown>> = {
  // The number of cpus sets how many metadata requests are ahead; the registry client has its own limit.
  os: { homedir: () => '/', cpus: () => new Array(8) },
  url: { URL },
  util: { inspect: { custom: Symbol.for('nodejs.util.inspect.custom') } },
};

function hostProcess(
  { cwd, warn }: Pick<NpmHost, 'cwd' | 'warn'>,
  explainConflict: (conflict: object) => string,
) {
  return {
    platform: 'linux',
    arch: 'wasm32',
    version: NODE_VERSION,
    env: {},
    // npm finds the libc by it.
    report: { getReport: () => ({ header: { glibcVersionRuntime: '2.36' } }) },
    stderr: {},
    cwd: () => cwd,
    emit(event: string, level: string, heading: string, text: string, about?: object) {
      if (event !== 'log' || level !== 'warn') return;
      warn?.(heading, text);
      if (!about) return;
      if (heading !== 'ERESOLVE') return warn?.(heading, JSON.stringify(about));
      let explanation: string;
      try {
        explanation = explainConflict(about);
      } catch {
        return; // npm cannot explain every conflict it passes over, and installs all the same
      }
      warn?.('', explanation);
    },
  };
}

/** chalk that colors nothing. */
const PLAIN: object = new Proxy((text: string) => text, { get: () => PLAIN });

/** npm's CLI prints these from the error's fields. */
function explained(npm: ArboristModules, error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const { code, pkgid, required, current } = error as Error &
    Readonly<Record<'code' | 'pkgid' | 'required' | 'current', unknown>>;
  if (code === 'ERESOLVE')
    error.message = `ERESOLVE ${error.message}\n\n${npm.eresolve.report(error, PLAIN, PLAIN).explanation}`;
  if (code === 'EBADPLATFORM')
    error.message = `EBADPLATFORM Unsupported platform for ${pkgid}: wanted ${JSON.stringify(required)} (current: ${JSON.stringify(current)})`;
  return error;
}

const no = () => false;

/** `node:fs/promises` as Arborist uses it. */
function fsPromises(
  { vfs, canStay }: Pick<NpmHost, 'vfs' | 'canStay'>,
  overlay: ReadonlyMap<string, string | null>,
) {
  const statOf = async (path: string) => {
    const over = overlay.get(path);
    if (over === null) throw new VfsError('ENOENT', path);
    if (over !== undefined && !(await vfs.exists(path)))
      return { isFile: true, isDirectory: false, isSymbolicLink: false, mtime: 0 };
    return await vfs.stat(path);
  };
  const asNode = (stat: {
    readonly isFile: boolean;
    readonly isDirectory: boolean;
    readonly isSymbolicLink?: boolean;
    readonly mtime?: number;
  }) => ({
    mtime: new Date(stat.mtime ?? 0),
    isFile: () => stat.isFile,
    isDirectory: () => stat.isDirectory,
    isSymbolicLink: () => stat.isSymbolicLink === true,
    ...{ isBlockDevice: no, isCharacterDevice: no, isFIFO: no, isSocket: no },
  });
  return {
    readFile: async (path: string) => {
      const over = overlay.get(path);
      if (over === null) throw new VfsError('ENOENT', path);
      return over ?? (await vfs.readFileText(path));
    },
    access: async (path: string) => void (await statOf(path)),
    stat: async (path: string) => asNode(await statOf(path)),
    lstat: async (path: string) => {
      if (path === '/') return asNode(await statOf(path));
      const name = path.slice(path.lastIndexOf('/') + 1);
      const entry = (await vfs.readdir(dirname(path))).find((found) => found.name === name);
      if (entry === undefined) throw new VfsError('ENOENT', path);
      return asNode(entry);
    },
    readdir: async (path: string, { withFileTypes = false } = {}) => {
      const entries = await vfs.readdir(path);
      if (withFileTypes) return entries.map((entry) => ({ name: entry.name, ...asNode(entry) }));
      const names = entries.map(({ name }) => name);
      if (!/\/node_modules(\/@[^/]+)?$/.test(path)) return names;
      // A directory of no version is what an install cut off left, or the user's own: npm would
      // keep its place for it and put the package elsewhere.
      const isKept = async (name: string) => {
        if (/^[.@]/.test(name)) return true;
        const at = joinPath(path, name);
        const { name: own, version } = (await packageIn(vfs, at)) ?? {};
        return typeof version === 'string' && canStay(lockfilePathBareName(at), own, version);
      };
      const kept = await Promise.all(names.map(isKept));
      return names.filter((_, index) => kept[index]);
    },
    readlink: (path: string) => vfs.readlink(path),
  };
}

/** `fs.readdir` as npm's glob calls it, which finds the members of `workspaces`. */
const withCallback =
  <A extends readonly unknown[], R>(read: (...args: A) => Promise<R>) =>
  (...args: [...A, (error: unknown, result?: R) => void]) => {
    const done = args.pop() as (error: unknown, result?: R) => void;
    read(...(args as unknown as A)).then((result) => done(null, result), done);
  };

/** pacote's registry fetcher: the version npm takes, its manifest normalized as npm does. */
async function registryManifest(
  npm: ArboristModules,
  host: NpmHost,
  request: NpaSpec,
): Promise<NpmManifest> {
  const spec = request.subSpec ?? npm.npa(request);
  if (spec.name === null || !['version', 'range', 'tag'].includes(spec.type))
    throw new NotImplementedError(`npm-client.dependency-spec.${spec.type}`, request.raw);
  const packument = await host.packument(spec.name, spec.fetchSpec);
  const picked = npm.pickManifest(packument, spec.fetchSpec, {
    nodeVersion: NODE_VERSION,
    npmVersion: NPM_VERSION,
  });
  const manifest = await normalized(npm, picked);
  // Arborist's own check, here for `onUnread`.
  if (!manifest.version)
    throw Object.assign(new Error(`incomplete manifest for ${spec.name}, missing version`), {
      code: 'EINCOMPLETEMANIFEST',
    });
  const dist = manifest.dist as { tarball?: string } | undefined;
  return {
    ...manifest,
    _from: request.raw,
    _resolved: dist?.tarball,
    _integrity: dist && manifestIntegrity(manifest as never, spec.name),
  };
}

async function normalized(npm: ArboristModules, content: object) {
  const steps = npm.PackageJson.normalizeSteps.filter((step) => step !== '_attributes');
  return (await new npm.PackageJson().fromContent(content).normalize({ steps })).content;
}
