import type { FsSync, VfsMutationIntent, VfsPathPreflight } from '@riftydev/vfs';
import { VfsError, isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { INSTALL_STAMP_BASENAME, isInstallStampPath } from '../glue/install-stamp.ts';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import { contains } from './guest-layout.ts';

/** One `cp -r` step; a link is copied as a link, never walked (ADR-0596). */
export type InstallClaimCopyEntry =
  | { readonly source: string; readonly target: string; readonly kind: 'file' | 'link' }
  | {
      readonly source: string;
      readonly target: string;
      readonly kind: 'dir';
      readonly mode?: number;
    };

/** Apply one plan entry through `fs` (Node `cpSync`: a link as a link, a directory with its mode). */
export function applyCopyEntry(fs: FsSync, entry: InstallClaimCopyEntry): void {
  if (entry.kind === 'dir') fs.mkdirSync(entry.target, { recursive: true, mode: entry.mode });
  else if (entry.kind === 'file') fs.copyFileSync(entry.source, entry.target);
  else {
    const existing = lstatOrNull(fs, entry.target);
    if (existing?.isDirectory) throw new VfsError('EISDIR', entry.target);
    if (existing !== null) fs.rmSync(entry.target, {});
    fs.symlinkSync(fs.readlinkSync(entry.source), entry.target);
  }
}

export function reservedInstallClaimError(path: string): VfsError {
  return new VfsError('EPERM', path, `EPERM: reserved install-stamp authority claim path: ${path}`);
}

export function canonicalClaimGuardPath(path: string): string {
  if (!isAbsolute(path)) throw new Error(`VFS path must be absolute (ADR-0199); got: '${path}'`);
  return normalizePath(path);
}

/** Shared claim ingress policy; no revision, journal, or dependency-byte tracking. */
export class InstallClaimGuard {
  constructor(
    private readonly fs: FsSync,
    private readonly stampPaths?: ReadonlySet<string>,
  ) {}

  #pending: ((path: string) => boolean) | undefined;

  /** Own the write fence for the same FIFO slot as the late claim transitions. */
  async withPreflight<T>(
    projectRoot: string,
    scope: Extract<VfsMutationIntent, { kind: 'replace-contents' }>,
    admit: VfsPathPreflight,
    apply: (check: VfsPathPreflight) => Promise<T>,
  ): Promise<T> {
    const early = scope.prepare?.map((path) => joinPath(scope.path, path)) ?? [];
    if (early.some((path) => path === scope.path || !contains(scope.path, path)))
      throw new Error('preflight preparation must be below the contents scope');
    let available = true;
    let pending: Promise<void> | undefined;
    this.#pending = (path) =>
      (contains(projectRoot, path) || contains(scope.path, path)) &&
      !early.some((root) => contains(root, path));
    try {
      return await apply(async (paths) => {
        if (!available) throw new Error('contents preflight already used or outside its FIFO slot');
        available = false;
        pending = admit(paths);
        await pending;
        this.#pending = undefined;
      });
    } finally {
      available = false;
      // Even a producer that forgot to await admission cannot release the FIFO early.
      await pending?.catch(() => {});
      this.#pending = undefined;
    }
  }

  assertWrites(paths: readonly string[]): void {
    this.assertPaths(paths);
    const blocked = this.#pending && paths.find(this.#pending);
    if (blocked) throw new Error(`contents write before preflight: ${blocked}`);
  }

  assertPaths(paths: readonly string[]): void {
    const reserved = paths.map(canonicalClaimGuardPath).find(isInstallStampPath);
    if (reserved) throw reservedInstallClaimError(reserved);
  }

  copyPlan(source: string, target: string): readonly InstallClaimCopyEntry[] {
    const plan: InstallClaimCopyEntry[] = [];
    const visit = (currentSource: string, currentTarget: string): void => {
      if (isInstallStampPath(currentSource)) return;
      if (isInstallStampPath(currentTarget)) throw reservedInstallClaimError(currentTarget);
      const stat = this.fs.lstatSync(currentSource);
      if (!stat.isDirectory) {
        const kind = stat.isSymbolicLink === true ? 'link' : 'file';
        plan.push({ source: currentSource, target: currentTarget, kind });
        return;
      }
      plan.push({ source: currentSource, target: currentTarget, kind: 'dir', mode: stat.mode });
      for (const child of this.children(currentSource)) {
        visit(joinPath(currentSource, child.name), joinPath(currentTarget, child.name));
      }
    };
    visit(source, target);
    return plan;
  }

  firstInSubtree(root: string): string | null {
    if (isInstallStampPath(root)) return root;
    if (this.stampPaths !== undefined) {
      if (this.stampPaths.size === 0) return null;
      const prefix = root === '/' ? '/' : `${root}/`;
      let first: string | null = null;
      for (const path of this.stampPaths) {
        if ((path === root || path.startsWith(prefix)) && (first === null || path < first)) {
          first = path;
        }
      }
      return first;
    }
    if (!lstatOrNull(this.fs, root)?.isDirectory) return null;
    for (const child of this.children(root)) {
      const found = this.firstInSubtree(joinPath(root, child.name));
      if (found) return found;
    }
    return null;
  }

  firstInTransfer(source: string, target: string): string | null {
    if (isInstallStampPath(source)) return source;
    if (isInstallStampPath(target)) return target;
    if (this.stampPaths !== undefined) {
      if (!this.fs.lstatSync(source).isDirectory) return null;
      if (this.stampPaths.size > 0) {
        const prefix = source === '/' ? '/' : `${source}/`;
        let first: string | null = null;
        for (const path of this.stampPaths) {
          if ((path === source || path.startsWith(prefix)) && (first === null || path < first)) {
            first = path;
          }
        }
        if (first !== null) return first;
      }
      if (target === '/node_modules' || target.endsWith('/node_modules')) {
        const candidate = joinPath(source, INSTALL_STAMP_BASENAME);
        if (lstatOrNull(this.fs, candidate) !== null) {
          return joinPath(target, INSTALL_STAMP_BASENAME);
        }
      }
      return null;
    }
    if (!this.fs.lstatSync(source).isDirectory) return null;
    for (const child of this.children(source)) {
      const found = this.firstInTransfer(
        joinPath(source, child.name),
        joinPath(target, child.name),
      );
      if (found) return found;
    }
    return null;
  }

  private children(path: string) {
    return [...this.fs.readdirSync(path)].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }
}

// Every project can reach the entire sandbox through absolute paths, --prefix or a script.
export function assertFreshSandbox(fs: FsSync, root = '/'): void {
  const stamp = new InstallClaimGuard(fs).firstInSubtree(root);
  if (stamp)
    throw new Error(`Original npm requires a new sandbox: npm-client installation at ${stamp}`);
}
