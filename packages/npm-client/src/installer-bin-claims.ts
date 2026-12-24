/** What an install will link, decided before it writes: package targets and launcher owners. */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { builtinShadowSubstitutionCatalog } from '@riftydev/shadow-registry/internal';
import type { Vfs } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import { lockfilePathBareName } from './installer-lockfile-reader.ts';
import type { PinnedPackage } from './installer-walk.ts';
import type { ShadowSubstitutionPlan } from './internal/shadow/planner.ts';
import { pinnedShadowSubstitutions } from './internal/shadow/substitution.ts';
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
} from './linker.ts';

/** Compute and contain the complete tarball target set before link mutates. */
export function packageLinkTargets(
  root: string,
  packages: readonly PreparedInstallPackage[],
): readonly string[] {
  const canonicalRoot = normalizePath(root);
  const targets = new Set<string>();
  for (const prepared of packages) {
    const pkg = prepared.package;
    const packageRoot = joinPath(canonicalRoot, prepared.relativePath);
    if (!isStrictDescendant(canonicalRoot, packageRoot)) {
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
  packages: readonly PreparedInstallPackage<PinnedPackage>[],
  shadowPlan: ShadowSubstitutionPlan,
  companionOnlyInstallPaths: ReadonlySet<string>,
): readonly PackageBinSource[] {
  const sources: PackageBinSource[] = packages.map((prepared) => ({
    package:
      companionOnlyInstallPaths.has(prepared.relativePath) ||
      pinnedShadowSubstitutions.has(prepared.package)
        ? { name: prepared.package.name }
        : prepared.package,
    nodeModulesDir: prepared.nodeModulesDir,
  }));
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

/** The launchers an install writes, and the prior lock's launchers no installed package claims now. */
export interface SettledPackageBins {
  readonly links: readonly PackageBinClaim[];
  readonly removed: readonly string[];
}

/**
 * npm 11's owner of a command that several packages claim (ADR-0633): a package this install adds or
 * changes takes the launcher, an unchanged tree keeps its holder, ties go by path order.
 * Reads the tree, so it runs before the install writes to it. `vfs` null: a clean tree. The
 * launchers of `skipped` packages that are on disk, where the install leaves them, stay.
 */
export async function settlePackageBins(
  vfs: Vfs | null,
  root: string,
  sources: readonly PackageBinSource[],
  prior: Lockfile | null,
  next: Lockfile,
  skipped: ReadonlySet<string>,
): Promise<SettledPackageBins> {
  const isUnchanged = async (claim: PackageBinClaim): Promise<boolean> => {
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
  for (const group of groupPackageBinClaims(sources)) {
    const launcher = packageBinPath(group[0]);
    claimed.add(launcher);
    let owner = group[0];
    if (group.length > 1) {
      const unchanged = await Promise.all(group.map(isUnchanged));
      const held = await textIfExists(vfs, joinPath(root, launcher));
      const targets = await Promise.all(
        group.map((claim) =>
          textIfExists(vfs, joinPath(root, claim.nodeModulesDir, claim.owner, claim.target)),
        ),
      );
      owner =
        group.find((_, index) => !unchanged[index]) ??
        // Real npm leaves a link, which reads as the holder's own file.
        group.find((claim, i) => held === packageBinShim(claim) || held === targets[i]) ??
        owner;
    }
    links.push(owner);
  }
  const priorClaims = lockfilePackageBins(prior);
  for (const claim of priorClaims) {
    const path = `${claim.nodeModulesDir}/${claim.owner}`;
    if (skipped.has(path) && (await installedVersion(vfs, joinPath(root, path))) !== null)
      claimed.add(packageBinPath(claim));
  }
  const removed = priorClaims.map(packageBinPath).filter((path) => !claimed.has(path));
  return { links, removed: [...new Set(removed)] };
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
  return Object.entries(lockfile?.packages ?? {}).flatMap(([installPath, { bin }]) => {
    // Workspace folders are not under node_modules; a path that escapes it is not npm's.
    const isInstalled =
      installPath.startsWith('node_modules/') && normalizePath(installPath) === installPath;
    if (!isInstalled || bin === undefined) return [];
    const name = lockfilePathBareName(installPath);
    return normalizePackageBinSource({
      package: { name, bin },
      nodeModulesDir: packageNodeModulesDir(installPath, name),
    });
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
