/** What an install will link, decided before it writes: package targets and launcher owners. */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { builtinShadowSubstitutionCatalog } from '@riftydev/shadow-registry/internal';
import type { Vfs } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import type {
  Lockfile,
  PackageBinClaim,
  PackageBinSource,
  PreparedInstallPackage,
} from './linker.ts';
import {
  groupPackageBinClaims,
  normalizePackageBinSource,
  packageBinPath,
  packageBinShim,
  packageBinTarget,
} from './linker.ts';
import { lockfilePathBareName, placesBelow } from './lockfile-lookup.ts';

/** Compute and contain the complete tarball target set before link mutates. */
export function packageLinkTargets(
  root: string,
  packages: readonly PreparedInstallPackage[],
  /** Directories links lead to. */
  linked: readonly string[] = [],
): readonly string[] {
  const roots = ['', ...linked].map((dir) => joinPath(normalizePath(root), dir));
  const targets = new Set<string>();
  for (const prepared of packages) {
    const pkg = prepared.package;
    const packageRoot = joinPath(normalizePath(root), prepared.relativePath);
    if (!roots.some((dir) => isStrictDescendant(dir, packageRoot))) {
      throw invalidPackageLinkPath(prepared.relativePath, `install path for ${pkg.name}`);
    }
    targets.add(packageRoot);
    for (const entryPath of Object.keys(pkg.files)) {
      assertSafePackageRelativePath(entryPath, `tar entry for ${pkg.name}`);
      const target = joinPath(packageRoot, entryPath);
      if (!isStrictDescendant(packageRoot, target)) {
        throw invalidPackageLinkPath(entryPath, `tar entry for ${pkg.name}`);
      }
      targets.add(target);
    }
  }
  return [...targets];
}

export function installPackageBinSources(
  packages: readonly PreparedInstallPackage[],
  shadowPlan: ShadowSubstitutionPlan,
): readonly PackageBinSource[] {
  const sources: PackageBinSource[] = [...packages];
  for (const substitution of shadowPlan.substitutions) {
    const recipe = builtinShadowSubstitutionCatalog.recipes.find(
      (candidate) => candidate.id === substitution.substitutionId,
    );
    if (!recipe) {
      throw new NotImplementedError(
        `shadow-registry.substitutionRecipe.${substitution.substitutionId}`,
      );
    }
    sources.push({
      package: {
        name: substitution.materialization.name,
        bin: { ...recipe.materialization.bin },
      },
      nodeModulesDir: packageNodeModulesDir(
        substitution.materialization.installPath,
        substitution.materialization.name,
      ),
    });
  }
  return sources;
}

/** The launchers an install writes, and those of the prior lock and of npm's record no installed
 * package claims now. */
export interface SettledPackageBins {
  readonly links: readonly PackageBinClaim[];
  readonly removed: readonly string[];
}

/**
 * npm 11's owner of a command that several packages claim (ADR-0633): a package this install adds or
 * changes takes the launcher, an unchanged tree keeps its holder, ties go by path order.
 * Reads the tree, so it runs before the install writes to it. `vfs` null: a clean tree.
 */
export async function settlePackageBins(
  vfs: Vfs | null,
  root: string,
  sources: readonly PackageBinSource[],
  prior: Lockfile | null,
  next: Lockfile,
  /** npm's record of `node_modules`. */
  record: Lockfile | null,
): Promise<SettledPackageBins> {
  const groups = groupPackageBinClaims(sources);
  const isShared = groups.some((group) => group.length > 1);
  const known = prior && isShared ? await namesAskedFor(vfs, root, prior, record) : null;
  const isUnchanged = async (claim: PackageBinClaim): Promise<boolean> => {
    if (claim.isLink) return true; // takes no command from another
    // A stand-in nobody had asked for: npm would not have had it.
    if (known && !known.has(claim.owner)) return false;
    const path = `${claim.nodeModulesDir}/${claim.owner}`;
    const before = prior?.packages[path];
    const after = next.packages[path];
    // The lock alone may describe another checkout; the directory alone may be a removed package's.
    const isLocked =
      prior === null ||
      (before?.version === after?.version && before?.integrity === after?.integrity);
    return isLocked && (await installedVersion(vfs, joinPath(root, path))) === after?.version;
  };
  const links: PackageBinClaim[] = [];
  const claimed = new Set<string>();
  for (const group of groups) {
    const launcher = packageBinPath(group[0]);
    claimed.add(launcher);
    let owner = group[0];
    if (group.length > 1) {
      const unchanged = await Promise.all(group.map(isUnchanged));
      owner =
        group.find((_, index) => !unchanged[index]) ??
        (await currentOwner(vfs, joinPath(root, launcher), group)) ??
        owner;
    }
    links.push(owner);
  }
  // Where a link goes now, the package went whole: below it is what the link leads to.
  const linked = sources.flatMap(({ isLink, nodeModulesDir, package: { name } }) =>
    isLink ? [`${nodeModulesDir}/${name}/`] : [],
  );
  const removed = [prior, record]
    .flatMap(lockfilePackageBins)
    .map(packageBinPath)
    .filter((path) => !claimed.has(path) && !linked.some((dir) => path.startsWith(dir)));
  return { links, removed: [...new Set(removed)] };
}

async function currentOwner(vfs: Vfs | null, path: string, group: readonly PackageBinClaim[]) {
  if (!vfs) return;
  try {
    const target = await vfs.readlink(path);
    return group.find((claim) => target === packageBinTarget(claim));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT') return;
    if (code !== 'EINVAL') throw error;
    // Per-file OPFS, or a launcher from an earlier install.
    const text = await vfs.readFileText(path);
    return group.find((claim) => text === packageBinShim(claim));
  }
}

/** By the project and by what the last install left on disk; an optional peer is no request. */
async function namesAskedFor(
  vfs: Vfs | null,
  root: string,
  { packages }: Lockfile,
  record: Lockfile | null,
): Promise<ReadonlySet<string>> {
  const asked = await Promise.all(
    Object.entries(packages).map(async ([path, entry]) => {
      const isInstalled =
        path === '' ||
        record?.packages?.[path] !== undefined ||
        (await installedVersion(vfs, joinPath(root, path))) !== null;
      if (!isInstalled) return [];
      const peers = Object.keys(entry.peerDependencies ?? {}).filter(
        (name) => !entry.peerDependenciesMeta?.[name]?.optional,
      );
      const { dependencies, devDependencies, optionalDependencies } = entry;
      return [
        ...peers,
        ...Object.keys({ ...dependencies, ...devDependencies, ...optionalDependencies }),
      ];
    }),
  );
  return new Set(asked.flat());
}

async function textIfExists(vfs: Vfs | null, path: string): Promise<string | null> {
  return vfs !== null && (await vfs.exists(path)) ? await vfs.readFileText(path) : null;
}

async function installedVersion(vfs: Vfs | null, packageRoot: string): Promise<unknown> {
  const text = await textIfExists(vfs, joinPath(packageRoot, 'package.json'));
  if (text === null) return null;
  try {
    return (JSON.parse(text) as { version?: unknown } | null)?.version;
  } catch {
    // Torn by an interrupted install: not the package this install leaves.
    return null;
  }
}

function lockfilePackageBins(lockfile: Lockfile | null): readonly PackageBinClaim[] {
  const packages = lockfile?.packages ?? {};
  const isPlace = placesBelow(
    Object.values(packages).flatMap(({ link, resolved }) => (link && resolved ? [resolved] : [])),
  );
  return Object.entries(packages).flatMap(([installPath, { link, resolved = '', ...entry }]) => {
    const bin = link ? packages[resolved]?.bin : entry.bin;
    // What a link leads to is not under node_modules; a path that escapes it is not npm's.
    const isInstalled = isPlace(installPath) && normalizePath(installPath) === installPath;
    if (!isInstalled || bin === undefined) return [];
    const name = lockfilePathBareName(installPath);
    const nodeModulesDir = packageNodeModulesDir(installPath, name);
    try {
      return normalizePackageBinSource({ package: { name, bin }, nodeModulesDir });
    } catch {
      return []; // names no launcher rifty has written
    }
  });
}

function packageNodeModulesDir(installPath: string, packageName: string): string {
  const suffix = `/${packageName}`;
  if (!installPath.endsWith(suffix)) {
    throw new TypeError(`package bin source has invalid install path ${installPath}`);
  }
  return installPath.slice(0, -suffix.length);
}

function isStrictDescendant(root: string, path: string): boolean {
  return path !== root && path.startsWith(root === '/' ? '/' : `${root}/`);
}

function assertSafePackageRelativePath(path: string, label: string): void {
  if (path === '' || path.startsWith('/') || path.split('/').includes('..')) {
    throw invalidPackageLinkPath(path, label);
  }
}

function invalidPackageLinkPath(path: string, label: string): Error {
  return Object.assign(new Error(`Invalid package ${label}: ${path}`), {
    code: 'EINVALIDPACKAGETAR' as const,
    path,
  });
}
