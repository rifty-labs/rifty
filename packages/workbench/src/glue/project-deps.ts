/**
 * Project package-tree helpers shared by the owner package adapter: foreign-tree
 * clearing before install and template-owned node_modules seeding. Dependency
 * arrival itself is the package acquisition authority's: Playground first
 * materialization (snapshot restore or deferred install, ADR-0394), Workbench
 * SDK open (`activate-and-ensure`: an existing tree stays as it is; with none, or an empty one, an
 * install when a registry is configured; a failure opens the project without them, ADR-0635) and explicit
 * npm install. No open path restores a snapshot on a stamp miss (ADR-0415).
 */
import { INSTALL_RECORD_NAME } from '@riftydev/io/internal/install-record';
import type { FsSync, VfsMutationIntent } from '@riftydev/vfs';
import { dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { isSegmentContained } from './project-seed-paths.ts';
import { lstatOrNull } from './vfs-entries.ts';
import type { WorkspaceArchiveFs } from './workspace-archive.ts';

/** `node_modules` holds anything but rifty's install record and the definition's own files as it has
 * them (`seedFiles`), which an open puts there before packages. Not a directory, or unreadable: the
 * user's, as it stands (ADR-0635, Corrections 2027-01-02). */
export function hasDependencyTree(
  fsSync: FsSync,
  root: string,
  seedFiles: Readonly<Record<string, string | Uint8Array>>,
): boolean {
  const modules = joinPath(root, 'node_modules');
  const stat = lstatOrNull(fsSync, modules);
  if (!stat?.isDirectory) return stat !== null;
  const record = joinPath(modules, INSTALL_RECORD_NAME);
  const own = new Map(Object.entries(seedFiles).map(([path, file]) => [normalizePath(path), file]));
  const isAsDefined = (path: string, file: string | Uint8Array): boolean => {
    const defined = typeof file === 'string' ? new TextEncoder().encode(file) : file;
    const bytes = fsSync.readFileBytesSync(path);
    return bytes.length === defined.length && bytes.every((byte, at) => byte === defined[at]);
  };
  const holdsMore = (dir: string): boolean =>
    fsSync.readdirSync(dir).some(({ name, isFile, isDirectory }) => {
      const path = joinPath(dir, name);
      if (path === record) return false;
      const file = own.get(path);
      if (isFile && file !== undefined) return !isAsDefined(path, file);
      if (!isDirectory) return true;
      return ![...own.keys()].some((at) => at.startsWith(`${path}/`)) || holdsMore(path);
    });
  try {
    return holdsMore(modules);
  } catch {
    return true;
  }
}

/** Drop a foreign/stale node_modules + lockfile so a from-scratch install starts
 *  clean (best-effort: a fresh boot has nothing to remove). */
export function clearProjectTree(fsSync: WorkspaceArchiveFs, root: string): void {
  fsSync.rmSync(joinPath(root, 'node_modules'), { recursive: true, force: true });
  fsSync.rmSync(joinPath(root, 'package-lock.json'), { force: true });
}

/** Removes a tree the install replaces. Of this project's own one the dot entries stay, as npm
 *  leaves them (`.cache`, `.prisma`), but for what an install writes; the claim is its writer's. */
export function clearInstalledTree(fsSync: FsSync, root: string, isForeign: boolean): void {
  const modules = joinPath(root, 'node_modules');
  const isOwn = !isForeign && lstatOrNull(fsSync, modules)?.isDirectory === true;
  const replaced = isOwn
    ? fsSync
        .readdirSync(modules)
        .filter(({ name }) => !name.startsWith('.') || /^\.(?:bin|package-lock\.json)$/.test(name))
        .map(({ name }) => joinPath(modules, name))
    : [modules];
  for (const path of replaced) fsSync.rmSync(path, { recursive: true, force: true });
}

export interface PrepareProjectInstallTreeOptions {
  /** Optional owned manifest replacement; omit when the live project owns package.json. */
  readonly packageJsonText?: string;
  readonly currentSlug: string;
  readonly priorSlug?: string;
  readonly priorTrustedTree: boolean;
  /** The caller clears `node_modules` itself, once the install can no longer fail to resolve. */
  readonly keepTree?: boolean;
}

/** Keep a covering lock for the same project; foreign claims own neither tree nor lock. */
export function prepareProjectInstallTree(
  fsSync: WorkspaceArchiveFs,
  root: string,
  opts: PrepareProjectInstallTreeOptions,
): void {
  if (opts.priorTrustedTree) return;
  if (!opts.keepTree)
    fsSync.rmSync(joinPath(root, 'node_modules'), { recursive: true, force: true });
  if (opts.priorSlug !== undefined && opts.priorSlug !== opts.currentSlug) {
    fsSync.rmSync(joinPath(root, 'package-lock.json'), { force: true });
  }
  if (opts.packageJsonText !== undefined) {
    const packageJsonPath = joinPath(root, 'package.json');
    const expectedPackageJson = new TextEncoder().encode(opts.packageJsonText);
    const currentPackageJson = fsSync.existsSync(packageJsonPath)
      ? fsSync.readFileBytesSync(packageJsonPath)
      : undefined;
    if (
      currentPackageJson === undefined ||
      currentPackageJson.byteLength !== expectedPackageJson.byteLength ||
      currentPackageJson.some((byte, index) => byte !== expectedPackageJson[index])
    ) {
      fsSync.writeFileSync(packageJsonPath, expectedPackageJson);
    }
  }
}

function isTemplateNodeModulesFile(root: string, path: string): boolean {
  const nodeModules = normalizePath(`${root}/node_modules`);
  const normalized = normalizePath(path);
  return normalized !== nodeModules && isSegmentContained(normalized, nodeModules);
}

/** Exact missing template-owned files; sample only at the package FIFO head. */
export function templateNodeModulesSeedMutationIntents(
  fsSync: Pick<WorkspaceArchiveFs, 'existsSync'>,
  root: string,
  seedFiles: Readonly<Record<string, string | Uint8Array>>,
): readonly VfsMutationIntent[] {
  return [...new Set(Object.keys(seedFiles).map((path) => normalizePath(path)))]
    .filter((path) => isTemplateNodeModulesFile(root, path) && !fsSync.existsSync(path))
    .sort((left, right) => left.localeCompare(right))
    .map((path) => ({ kind: 'write', path }));
}

/** Materialize template-owned declaration packages inside an active claim. */
export function seedTemplateNodeModulesFiles(
  fsSync: WorkspaceArchiveFs,
  root: string,
  seedFiles: Readonly<Record<string, string | Uint8Array>>,
): void {
  const encoder = new TextEncoder();
  for (const [path, content] of Object.entries(seedFiles)) {
    const normalized = normalizePath(path);
    if (!isTemplateNodeModulesFile(root, normalized)) continue;
    fsSync.mkdirSync(dirname(normalized), { recursive: true });
    if (!fsSync.existsSync(normalized)) {
      fsSync.writeFileSync(
        normalized,
        typeof content === 'string' ? encoder.encode(content) : new Uint8Array(content),
      );
    }
  }
}
