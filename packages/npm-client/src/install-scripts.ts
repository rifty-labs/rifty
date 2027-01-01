/**
 * Install scripts of packages (ADR-0649), in npm's order: `preinstall` of every package, bins,
 * `install`, `postinstall`; by depth, then path. A failed one of a required package fails the
 * install; an optional package goes, with the packages only it needs.
 */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { type PlacedLink, optionalAskers } from './install-packages.ts';
import { placedPackages } from './install-tree.ts';
import { BUNDLED_MANIFEST } from './installed-tree-cleanup.ts';
import { installScriptRefusal, leftOutForScript } from './installer-request.ts';
import type { InstallOptions } from './installer.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type { Lockfile, LockfileEntry, PreparedInstallPackage, ResolvedPackage } from './linker.ts';
import { isOwnPlace } from './lockfile-lookup.ts';
import type { ResolvedProject } from './project-tree.ts';

const EVENTS = ['preinstall', 'install', 'postinstall'] as const;
/** Of a directory a link leads to; npm runs them at every install, the commands linked after `prepare`. */
const LINK_EVENTS = ['preinstall', 'prepare', 'install', 'postinstall'] as const;
export type InstallScriptEvent = (typeof LINK_EVENTS)[number];

/** A package of the tree that has install scripts. */
export interface InstallScriptPackage {
  /** By the registry: what its own manifest claims is not trusted. */
  readonly name: string;
  readonly version: string;
  /** Inside another package's tarball. */
  readonly bundled: boolean;
  /** The lock's archive URL: npm's `allowScripts` names the package by the name and version in it.
   * Empty: the lock had none, the version is not vouched for. Absent: bundled, or a link. */
  readonly resolved?: string;
  readonly scripts: Readonly<Partial<Record<InstallScriptEvent, string>>>;
}

export interface InstallScript {
  readonly event: InstallScriptEvent;
  readonly command: string;
  /** The package's directory. */
  readonly path: string;
  /** Its package.json. */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** npm's variables of the package's place in the tree (`npm_package_optional`, …). */
  readonly env: Readonly<Record<string, string>>;
}

export interface InstallScriptExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** What a host that can start processes gives the installer to run install scripts. */
export interface InstallScriptHost {
  run(script: InstallScript): Promise<InstallScriptExit>;
  rename(from: string, to: string): Promise<void>;
  /** `rm -rf`, also of a project a script installed there. */
  remove(path: string): Promise<void>;
  /** npm's `allowScripts`: a refused package is installed without its scripts. */
  denies?(pkg: InstallScriptPackage): boolean;
  /** Around all of them: the tree is in place, `plan` is what rifty substitutes in it. */
  during?<T>(plan: ShadowSubstitutionPlan, work: () => Promise<T>): Promise<T>;
}

/** A required package's script failed: the install is undone. */
export class InstallScriptError extends Error {
  override readonly name = 'InstallScriptError';
  constructor(
    readonly script: Pick<InstallScript, 'command' | 'path'>,
    readonly exit: InstallScriptExit,
  ) {
    super(`command failed: sh -c ${script.command} (in ${script.path})`);
  }
}

export interface ScriptedPackage extends InstallScriptPackage {
  readonly installPath: string;
  /** Whose tarball it came in: its own path when not bundled. */
  readonly owner: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  /** `installPath` is a directory of the user's, `owner` the link to it. */
  readonly isLink?: true;
}

type Tarball = ResolvedPackage & {
  readonly registryName?: string;
  readonly hasInstallScript?: true;
};

/** Which of the packages have install scripts; npm reads them where the registry or the lock says,
 * and goes into a tarball only by the lock. */
export function scriptedPackages(
  packages: readonly PreparedInstallPackage<Tarball>[],
  { packages: locked }: Lockfile,
  filled: readonly string[],
): readonly ScriptedPackage[] {
  const found: ScriptedPackage[] = [];
  for (const { package: pkg, relativePath } of packages) {
    const { files } = pkg;
    const add = (dir: string, bundled: boolean) => {
      const manifest = manifestIn(files, `${dir}package.json`);
      const scripts = installScriptsOf(manifest, Object.hasOwn(files, `${dir}binding.gyp`));
      if (Object.keys(scripts).length === 0) return;
      const url = filled.includes(relativePath) ? undefined : locked[relativePath]?.resolved;
      found.push({
        name: bundled ? String(manifest.name) : (pkg.registryName ?? pkg.name),
        version: bundled ? String(manifest.version) : pkg.version,
        bundled,
        ...(bundled ? {} : { resolved: url ?? '' }),
        scripts,
        installPath: `${relativePath}/${dir}`.slice(0, -1),
        owner: relativePath,
        manifest,
      });
    };
    if (pkg.hasInstallScript || Object.hasOwn(files, 'binding.gyp')) add('', false);
    if (!locked[relativePath]?.bundleDependencies?.length) continue;
    for (const file of Object.keys(files)) {
      const dir = BUNDLED_MANIFEST.exec(file)?.[1];
      if (dir !== undefined && locked[`${relativePath}/${dir}`.slice(0, -1)]) add(dir, true);
    }
  }
  return found.sort(byDepth(({ installPath }) => installPath));
}

/** The directories links lead to that have scripts, once a link. What a cycle in the tree is closed
 * with runs its own as a package. */
export async function linkedScripts(
  vfs: Vfs,
  cwd: string,
  links: readonly PlacedLink[],
): Promise<readonly ScriptedPackage[]> {
  const found: ScriptedPackage[] = [];
  for (const { name, version, relativePath, target } of links) {
    if (isOwnPlace(target)) continue;
    // Not the lock's, which has no scripts.
    const manifest = JSON.parse(await vfs.readFileText(joinPath(cwd, target, 'package.json')));
    const own = (manifest.scripts ?? {}) as Partial<Record<string, string>>;
    const scripts = Object.fromEntries(
      LINK_EVENTS.flatMap((event) => (own[event] ? [[event, own[event]]] : [])),
    );
    if (Object.keys(scripts).length === 0) continue;
    found.push({
      ...{ name, version, bundled: false, scripts, manifest, isLink: true },
      ...{ installPath: target, owner: relativePath },
    });
  }
  return found.sort(byDepth(({ owner }) => owner));
}

const byDepth =
  <T>(pathOf: (of: T) => string) =>
  (one: T, other: T): number => {
    const [a, b] = [pathOf(one), pathOf(other)];
    const depth = (path: string) => path.split('/node_modules/').length;
    return depth(a) - depth(b) || a.localeCompare(b, 'en');
  };

function manifestIn(
  files: Readonly<Record<string, Uint8Array>>,
  path: string,
): Readonly<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(files[path]));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    // npm: no scripts in a package.json it cannot read.
    return {};
  }
}

function installScriptsOf(
  { scripts, gypfile }: Readonly<Record<string, unknown>>,
  gyp: boolean,
): InstallScriptPackage['scripts'] {
  const declared = (scripts && typeof scripts === 'object' ? scripts : {}) as Record<
    string,
    unknown
  >;
  const found: Partial<Record<InstallScriptEvent, string>> = {};
  for (const event of EVENTS) {
    const command = declared[event];
    if (typeof command === 'string' && command !== '') found[event] = command;
  }
  if (gyp && gypfile !== false && !found.install && !found.preinstall)
    found.install = 'node-gyp rebuild';
  return found;
}

/** Runs one event of every package in turn. An optional package that failed joins `removed`; it goes
 * once all have run (npm's `_trashList`), so a later failure leaves its old version. */
export async function runInstallScripts(
  event: InstallScriptEvent,
  packages: readonly ScriptedPackage[],
  tree: {
    readonly cwd: string;
    readonly lockfile: Lockfile;
    readonly host: InstallScriptHost;
    readonly removed: Set<string>;
    /** What goes with an optional package that failed. */
    optionalSet(path: string): Iterable<string>;
    readonly checkpoint: () => void;
  },
): Promise<void> {
  const { cwd, lockfile, host, removed, checkpoint } = tree;
  for (const { installPath, owner, bundled, manifest, scripts, isLink } of packages) {
    const command = scripts[event];
    if (command === undefined || removed.has(installPath) || removed.has(owner)) continue;
    checkpoint();
    // npm: a bundled one's own marks; of a link, those of its directory.
    const marks: LockfileEntry = lockfile.packages[installPath]!;
    const { optional, dev, peer } = kindsOf(marks);
    // npm: these have neither, and `null` reaches the environment as text.
    const none = bundled || isLink ? 'null' : undefined;
    const { resolved = none, integrity = none } = marks;
    const path = joinPath(cwd, installPath);
    const exit = await host.run({
      event,
      command,
      path,
      manifest,
      env: {
        ...(resolved === undefined ? {} : { npm_package_resolved: resolved }),
        ...(integrity === undefined ? {} : { npm_package_integrity: integrity }),
        npm_package_optional: optional ? '1' : '',
        npm_package_dev: dev ? '1' : '',
        npm_package_peer: peer ? '1' : '',
        npm_package_dev_optional: marks.devOptional ? '1' : '',
      },
    });
    checkpoint();
    if (exit.code === 0) continue;
    if (!optional) throw new InstallScriptError({ command, path }, exit);
    for (const gone of tree.optionalSet(isLink ? owner : installPath)) removed.add(gone);
  }
}

/** What nobody asks for is of every kind. */
const kindsOf = (marks: LockfileEntry) =>
  marks.extraneous ? { optional: true, dev: true, peer: true } : marks;

/** Where nobody runs scripts: a required directory with one is refused; an optional one goes, as one
 * whose script failed, but takes nothing away: with something in its place, or in that of what goes
 * with it, it is refused too. What goes. */
export async function leaveUnrun(
  linked: readonly ScriptedPackage[],
  project: ResolvedProject,
  { vfs, cwd, foreignTree, onWarning = (line) => console.warn(line) }: InstallOptions,
): Promise<ReadonlySet<string>> {
  const { root, lockfile } = project.tree;
  const own = new Set(linked.map(({ owner }) => owner));
  const refused = linked.map(({ name, owner, installPath, scripts }) => {
    const error = installScriptRefusal(name, Object.keys(scripts)[0]);
    if (!kindsOf(lockfile.packages[installPath]!).optional) throw error;
    const asked = optionalAskers(root.inventory.get(owner), ({ location }) => !own.has(location));
    return { owner, error, subjects: asked.size > 0 ? asked : [`optional ${name}`] };
  });
  const gone = new Set<string>();
  const lines = new Set<string>();
  for (const { owner, error, subjects } of refused) {
    for (const path of optionalPaths(project, owner)) {
      gone.add(path);
      // Of another project's tree nothing stays.
      if (!foreignTree && (await isTaken(vfs, joinPath(cwd, path)))) throw error;
    }
    for (const subject of subjects) lines.add(leftOutForScript(subject, error));
  }
  for (const line of lines) onWarning(line);
  return gone;
}

/** By anything, a link to nothing too. */
const isTaken = async (vfs: Vfs, path: string): Promise<boolean> =>
  (await vfs.exists(path)) ||
  (await vfs.readlink(path).then(
    () => true,
    () => false,
  ));

/** What goes with an optional package whose script failed. */
export function optionalPaths({ tree, npm }: ResolvedProject, path: string): readonly string[] {
  // One in a tarball is no place of its own: npm's tree has it all the same.
  const node =
    placedPackages(tree.root).find(({ location }) => location === path) ??
    tree.root.inventory.get(path);
  if (!node) return [path];
  const gone = [...npm.dropOptional(node)].map(({ location }) => location);
  // Not the directory a link that goes leads to.
  return [...gone, ...tree.leaveOut()].filter(isOwnPlace);
}
