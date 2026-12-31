/**
 * Linker — writes a resolved set of packages into `node_modules/`.
 *
 * Each `ResolvedPackage` carries its `installPath`; the linker just writes the
 * tarball there. npm's Arborist decides the path (`install-tree.ts`), not here.
 */

import type { Vfs } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { ShadowSubstitutionLockfileTrace } from './internal/shadow/planner.ts';
import { type NormalizedPackageBin, type PackageBin, normalizePackageBin } from './package-bin.ts';

import { type TreeRemover, treeRemover } from './tree-remover.ts';

export { normalizePackageBin } from './package-bin.ts';

export interface ResolvedPackage {
  name: string;
  version: string;
  files: Record<string, Uint8Array>;
  /** File modes other than a fresh file's 0o644, by `files` key (ADR-0596). */
  modes?: Readonly<Record<string, number>>;
  /** Direct dependencies (already resolved transitively elsewhere). */
  dependencies: Record<string, string>;
  /** Raw npm package `bin` metadata. */
  bin?: PackageBin;
  /**
   * Project-root-relative write path (e.g. `node_modules/express` or
   * `node_modules/finalhandler/node_modules/ms`). Filled by `walkAndPin`
   * (M11 install nesting). Optional for pre-M11 callers — absent falls back
   * to flat `node_modules/<name>`.
   */
  installPath?: string;
}

export type NormalizedResolvedPackage = Omit<ResolvedPackage, 'bin'> & {
  bin?: NormalizedPackageBin;
};

export interface PreparedInstallPackage<TPackage extends ResolvedPackage = ResolvedPackage> {
  readonly package: TPackage;
  readonly relativePath: string;
  readonly nodeModulesDir: string;
}

export interface PackageBinSource {
  readonly package: Readonly<Pick<ResolvedPackage, 'name' | 'bin'>>;
  readonly nodeModulesDir: string;
  /** Of a directory of the user's: linked after all others, over nobody else's. */
  readonly isLink?: true;
}

export interface PackageBinClaim {
  readonly nodeModulesDir: string;
  readonly command: string;
  readonly owner: string;
  readonly target: string;
  readonly isLink?: true;
}

export function normalizePackageBinSource(source: PackageBinSource): readonly PackageBinClaim[] {
  const pkg = source.package;
  const claims: PackageBinClaim[] = [];
  for (const [command, target] of Object.entries(normalizePackageBin(pkg.name, pkg.bin) ?? {})) {
    claims.push({
      nodeModulesDir: source.nodeModulesDir,
      command,
      owner: pkg.name,
      target,
      ...(source.isLink && { isLink: true }),
    });
  }
  return claims;
}

export function normalizePackageBinSources(
  sources: readonly PackageBinSource[],
): readonly PackageBinClaim[] {
  const claims: PackageBinClaim[] = [];
  for (const source of sources) {
    for (const claim of normalizePackageBinSource(source)) claims.push(claim);
  }
  return claims;
}

/**
 * One group per launcher: every claim on a command in one `node_modules`, in the order npm's fresh
 * install and `npm ci` link them (Arborist `rebuild`: paths by `localeCompare(…, 'en')`). First wins.
 */
export function groupPackageBinClaims(
  sources: readonly PackageBinSource[],
): readonly (readonly [PackageBinClaim, ...PackageBinClaim[]])[] {
  const groups = new Map<string, [PackageBinClaim, ...PackageBinClaim[]]>();
  for (const claim of normalizePackageBinSources(sources)) {
    const key = packageBinPath(claim);
    const group = groups.get(key);
    if (group) group.push(claim);
    else groups.set(key, [claim]);
  }
  for (const group of groups.values()) {
    group.sort(
      (a, b) => Number(!!a.isLink) - Number(!!b.isLink) || a.owner.localeCompare(b.owner, 'en'),
    );
  }
  return [...groups.values()];
}

/** Project-relative path of the claim's launcher. */
export function packageBinPath(claim: PackageBinClaim): string {
  return `${claim.nodeModulesDir}/.bin/${claim.command}`;
}

/** `linked`: directories links lead to; npm puts there what theirs alone needs. */
export function preflightPackageInstallPaths<TPackage extends ResolvedPackage>(
  packages: readonly TPackage[],
  linked: readonly string[] = [],
): readonly PreparedInstallPackage<TPackage>[] {
  const prepared: PreparedInstallPackage<TPackage>[] = [];
  for (const pkg of packages) {
    const rawPath = pkg.installPath;
    const relativePath = rawPath ?? `node_modules/${pkg.name}`;
    const suffix = `node_modules/${pkg.name}`;
    const around = linked.find((dir) => relativePath.startsWith(`${dir}/node_modules/`));
    const inside = around === undefined ? relativePath : relativePath.slice(around.length + 1);
    if (
      !inside.startsWith('node_modules/') ||
      normalizePath(inside) !== inside ||
      (relativePath !== suffix && !relativePath.endsWith(`/${suffix}`))
    ) {
      throw invalidPackageInstallPath(relativePath, pkg.name);
    }
    prepared.push({
      package: pkg,
      relativePath,
      nodeModulesDir: relativePath.slice(0, relativePath.length - pkg.name.length - 1),
    });
  }
  return prepared;
}

function invalidPackageInstallPath(path: string, packageName: string): Error {
  return Object.assign(new Error(`Invalid package installPath for ${packageName}: ${path}`), {
    code: 'EINVALIDPACKAGETAR' as const,
    path,
  });
}

export async function link(
  vfs: Vfs,
  root: string,
  packages: readonly ResolvedPackage[],
): Promise<void> {
  const prepared = preflightPackageInstallPaths(packages);
  await linkPreparedInstallTree(vfs, root, prepared, () => {});
}

/**
 * Installer-owned cancellable entry. Kept off `src/index.ts`: cancellation
 * enters the public package through `InstallOptions.signal` (ADR-0314).
 */
export async function linkInstallTree(
  vfs: Vfs,
  root: string,
  packages: readonly ResolvedPackage[],
  checkpoint: () => void,
): Promise<void> {
  try {
    checkpoint();
    const prepared = preflightPackageInstallPaths(packages);
    await linkPreparedInstallTree(vfs, root, prepared, checkpoint);
  } catch (error) {
    checkpoint();
    throw error;
  }
}

export async function linkPreparedInstallTree(
  vfs: Vfs,
  root: string,
  packages: readonly PreparedInstallPackage[],
  checkpoint: () => void,
): Promise<void> {
  checkpoint();
  const claims = groupPackageBinClaims(packages).map(([first]) => first);
  await linkInstallPackageFiles(vfs, root, packages, checkpoint);
  await linkInstallPackageBins(vfs, root, claims, checkpoint);
}

/** Of one package: a large one gives way in between. The page is told of each group: small ones cost. */
const WRITES_AT_ONCE = 64;

export async function linkInstallPackageFiles(
  vfs: Vfs,
  root: string,
  packages: readonly PreparedInstallPackage[],
  checkpoint: () => void | Promise<void>,
): Promise<void> {
  const nodeModules = joinPath(root, 'node_modules');
  await vfs.mkdir(nodeModules, { recursive: true });
  await checkpoint();
  for (const prepared of packages) {
    await checkpoint();
    const pkg = prepared.package;
    const target = joinPath(root, prepared.relativePath);
    const entries = Object.entries(pkg.files);
    // #7 (perf-audit 2026-06-05): dedup distinct parent dirs into a Set (O(M*D)
    // per-file mkdir -> O(K) distinct mkdirs), then fan out the writes. Pre-create
    // ALL distinct dirs FIRST (serial) so no parallel write races a missing dir;
    // the writes are an independent write-only fan-out into already-created dirs,
    // so the settled write batch is order-independent and final state is identical.
    const dirs = new Set<string>([target]);
    const writes: Array<[string, Uint8Array]> = [];
    for (const [entryPath, data] of entries) {
      const fullPath = joinPath(target, entryPath);
      dirs.add(fullPath.slice(0, fullPath.lastIndexOf('/')));
      writes.push([fullPath, data]);
    }
    for (const dir of dirs) {
      await vfs.mkdir(dir, { recursive: true });
      await checkpoint();
    }
    for (let start = 0; start < writes.length; start += WRITES_AT_ONCE) {
      const failures: unknown[] = [];
      await Promise.all(
        writes
          .slice(start, start + WRITES_AT_ONCE)
          .map(([fullPath, data]) =>
            vfs.writeFile(fullPath, data).catch((error: unknown) => failures.push(error)),
          ),
      );
      await checkpoint();
      if (failures.length > 0) throw failures[0];
    }
    for (const [entryPath, mode] of Object.entries(pkg.modes ?? {})) {
      await vfs.chmod(joinPath(target, entryPath), mode);
      await checkpoint();
    }
  }
}

/** What stood there is gone (`removeReplacedPackages`), but for the same link. */
export async function linkInstallLinks(
  vfs: Vfs,
  root: string,
  links: readonly { readonly relativePath: string; readonly text: string }[],
  checkpoint: () => void | Promise<void>,
): Promise<void> {
  for (const { relativePath, text } of links) {
    await checkpoint();
    const path = joinPath(root, relativePath);
    await vfs.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    if ((await vfs.readlink(path).catch(() => null)) !== text) await vfs.symlink(text, path);
  }
}

/** bin-links `fixBin`: `0o777 & ~umask` on each linked bin's target. */
const EXEC_MODE = 0o755;

export function packageBinTarget(claim: PackageBinClaim): string {
  return `../${claim.owner}/${claim.target}`;
}

export function packageBinShim(claim: PackageBinClaim): string {
  return `#!/usr/bin/env node\nimport('${packageBinTarget(claim)}');\n`;
}

/** bin-links `fixBin`: env would look for `node\r`. */
async function dropHashbangCr(vfs: Vfs, path: string): Promise<void> {
  const bytes = await vfs.readFile(path);
  const cr = bytes.indexOf(0x0a) - 1;
  if (bytes[0] !== 0x23 || bytes[1] !== 0x21 || cr < 3 || bytes[cr] !== 0x0d) return;
  const fixed = new Uint8Array(bytes.length - 1);
  fixed.set(bytes.subarray(0, cr));
  fixed.set(bytes.subarray(cr + 1), cr);
  await vfs.writeFile(path, fixed);
}

export async function linkInstallPackageBins(
  vfs: Vfs,
  root: string,
  claims: readonly PackageBinClaim[],
  checkpoint: () => void | Promise<void>,
): Promise<void> {
  await linkBinsWith(await treeRemover(vfs, root, [], undefined), vfs, root, claims, checkpoint);
}

/** Whether a command without its file has the launcher of an earlier install: npm takes a package's own
 * away with its old version, a directory's once it leads to nothing. */
async function isOutdated(vfs: Vfs, binPath: string, claim: PackageBinClaim): Promise<boolean> {
  const text = await vfs
    .readlink(binPath)
    .catch(() => vfs.readFileText(binPath))
    .catch(() => '');
  const into = `../${claim.owner}/`;
  const isOwn = text.startsWith(into) || text.startsWith(`#!/usr/bin/env node\nimport('${into}`);
  return isOwn && !(claim.isLink && (await vfs.exists(binPath)));
}

export async function linkBinsWith(
  remover: TreeRemover,
  vfs: Vfs,
  root: string,
  claims: readonly PackageBinClaim[],
  checkpoint: () => void | Promise<void>,
  /** Moves what stands at a command aside (`TreeUndo.vacate`). */
  vacate?: (path: string) => Promise<void>,
): Promise<void> {
  for (const claim of claims) {
    await checkpoint();
    const binDir = joinPath(root, claim.nodeModulesDir, '.bin');
    await vfs.mkdir(binDir, { recursive: true });
    await checkpoint();
    const binPath = joinPath(binDir, claim.command);
    const targetPath = joinPath(root, claim.nodeModulesDir, claim.owner, claim.target);
    // First the file: a cancel or a failure here leaves what stands at the command.
    let hasFile = true;
    try {
      await vfs.chmod(targetPath, EXEC_MODE);
      await dropHashbangCr(vfs, targetPath);
    } catch (error) {
      const { code } = error as { code?: unknown };
      // As npm: a command whose file is not there is no command; a directory is linked.
      if (code === 'ENOENT') hasFile = false;
      else if (code !== 'EISDIR') throw error;
    } finally {
      await checkpoint();
    }
    if (!hasFile && !(await isOutdated(vfs, binPath, claim))) continue;
    // Real npm leaves a link here: a write would go through it, into a package's own file.
    await vacate?.(packageBinPath(claim));
    // Also after `vacate`, which does not look at the path where nothing stands: refuses a `.bin` that is a link.
    await remover.removeFile(packageBinPath(claim), claim.isLink);
    if (!hasFile) continue;
    // No checkpoint since the removal: a cancel finds what stood there, or the link.
    try {
      await vfs.symlink(packageBinTarget(claim), binPath);
    } catch (error) {
      // Per-file OPFS cannot store a link (ADR-0596).
      if ((error as { feature?: unknown }).feature !== 'opfs.files.symlink') throw error;
      await vfs.writeFile(binPath, packageBinShim(claim));
      await vfs.chmod(binPath, EXEC_MODE);
    }
    await checkpoint();
  }
}

/** Lockfile shape — npm-compatible "v3"-ish subset. */
export interface Lockfile {
  name: string;
  version: string;
  /** As the project's was; 3 where it had none. */
  lockfileVersion: 2 | 3;
  requires: true;
  packages: Record<string, LockfileEntry>;
  /** Of version 2: the same packages, for older npms. */
  readonly dependencies?: object;
  readonly rifty?: Readonly<{
    shadowSubstitutions: ShadowSubstitutionLockfileTrace;
  }>;
}

export interface LockfileEntry {
  /** Registry package name when the dependency key is an npm alias. */
  name?: string;
  version: string;
  resolved?: string;
  integrity?: string;
  /** Only in the root of an Eddy bundle's lock (`bundleLockfile`). */
  overrides?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  /** npm's marks: by which kinds of edges alone the project needs the package. */
  dev?: true;
  optional?: true;
  devOptional?: true;
  peer?: true;
  /** Nobody asks for it: npm keeps none of the marks above. */
  extraneous?: true;
  /** npm's flag: without it a replaying npm never runs the package's install scripts. */
  hasInstallScript?: true;
  cpu?: string[];
  os?: string[];
  bundleDependencies?: string[];
  inBundle?: boolean;
  link?: boolean;
  bin?: NormalizedPackageBin;
  /**
   * Persisted so the fast path can run the post-install missing-peer warn
   * pass without re-fetching every packument. npm stores `peerDependencies`
   * on lockfile v3 entries since v7, so this stays compatible with their
   * tooling (readers ignore unknown fields).
   */
  peerDependencies?: Record<string, string>;
  /** Without it npm takes every peer above as required, and `npm ci` refuses the lock. */
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  /** Exact built-in recipe attested by `lockfile.rifty.shadowSubstitutions`. */
  riftyShadowRecipe?: string;
}
