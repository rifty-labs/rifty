import type { FsSync, VfsMutationIntent, VfsPathPreflight } from '@riftydev/vfs';
import {
  VfsError,
  basename,
  dirname,
  isAbsolute,
  joinPath,
  normalizePath,
} from '@riftydev/vfs/internal';
import type { InstallStampClaimIo } from '../glue/install-stamp-authority.ts';
import { installStampPath, isInstallStampPath } from '../glue/install-stamp.ts';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import { contains } from './guest-layout.ts';
import { type MaybeSync, always } from './maybe-sync.ts';
import type { PackageInstallExecution } from './package-acquisition-types.ts';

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

/**
 * The paths at which a mutation could forge a claim (ADR-0261 correction 2027-01-01). A copy forges
 * only at its target: copied from a claim, the bytes are an ordinary file, as any a program writes
 * there; a copy onto a claim path is refused. Every other two-path mutation (rename) at both ends.
 */
export function claimIngressPaths(intent: VfsMutationIntent): readonly string[] {
  if ('path' in intent) return [intent.path];
  return intent.kind === 'copy' ? [intent.targetPath] : [intent.sourcePath, intent.targetPath];
}

/** What the fs does with a directory at a call's target, where it leaves that directory there. */
export type DirectoryOutcome = 'noop' | 'EEXIST' | 'EISDIR' | 'ENOTEMPTY';

/**
 * The one rule (E80): a call revokes no claim only where the fs's outcome is known without applying
 * it and the directory at its target surely stays as it is; every other cell is `null`: it revokes,
 * as before. A copy of a directory is such a cell: it may write a package.json below its target, or
 * through a link there. The record is not counted: Node's tree has none.
 */
export function directoryOutcome(fs: FsSync, intent: VfsMutationIntent): DirectoryOutcome | null {
  const at = 'path' in intent ? intent.path : intent.targetPath;
  const isDirectory = (path: string) => lstatOrNull(fs, path)?.isDirectory === true;
  if (!isDirectory(at)) return null;
  switch (intent.kind) {
    case 'mkdir':
    case 'utimes':
    case 'chmod':
      return 'noop';
    case 'symlink':
      return 'EEXIST';
    case 'write':
      // `crossMount`: a directory moved or copied there. Above a tree the other side is not named.
      return !intent.crossMount && basename(at) === 'node_modules' ? 'EISDIR' : null;
    case 'copy':
      return isDirectory(intent.sourcePath) ? null : 'noop';
    case 'rename':
      // In rename(2)'s order; a source that is not there is the fs's to answer.
      if (intent.sourcePath === at || lstatOrNull(fs, intent.sourcePath) === null) return 'noop';
      if (contains(intent.sourcePath, at)) return null;
      if (contains(at, intent.sourcePath)) return 'ENOTEMPTY';
      if (!isDirectory(intent.sourcePath)) return 'EISDIR';
      return fs.readdirSync(at).some(({ name }) => !isInstallStampPath(joinPath(at, name)))
        ? 'ENOTEMPTY'
        : null;
    default:
      return null;
  }
}

/** rename(2)'s own refusal by {@link directoryOutcome}, thrown before any claim is judged. */
export function assertRenameAnswers(fs: FsSync, sourcePath: string, targetPath: string): void {
  const outcome = directoryOutcome(fs, { kind: 'rename', sourcePath, targetPath });
  if (outcome === 'EISDIR' || outcome === 'ENOTEMPTY') throw new VfsError(outcome, targetPath);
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
  constructor(private readonly fs: FsSync) {}

  #pending: ((path: string) => boolean) | undefined;
  /** Claims the current FIFO slot revoked for a removal of exactly them; each answers it once. */
  readonly #revoked = new Set<string>();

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
    this.assertAdmitted(paths);
  }

  /** `copyFile(source, target)`: claim ingress as {@link claimIngressPaths}; both ends admitted. */
  assertCopy(sourcePath: string, targetPath: string): void {
    this.assertPaths(claimIngressPaths({ kind: 'copy', sourcePath, targetPath }));
    this.assertAdmitted([sourcePath, targetPath]);
  }

  /** Enough for a chmod: permission bits forge no claim. */
  assertAdmitted(paths: readonly string[]): void {
    const blocked = this.#pending && paths.find(this.#pending);
    if (blocked) throw new Error(`contents write before preflight: ${blocked}`);
  }

  /**
   * Roots whose claims a removal of `path` revokes (ADR-0261 correction 2026-12-28): the claim itself,
   * or with `recursive` each one below. A removal is no claim ingress; its revocation goes first.
   */
  revokedBy(path: string, recursive: boolean): string[] {
    // Below the record (a file) nothing is there: the fs answers, as Node's.
    if (isInstallStampPath(path)) return lstatOrNull(this.fs, path) ? [dirname(dirname(path))] : [];
    return recursive ? [...this.claimsIn(path)].map((claim) => dirname(dirname(claim))) : [];
  }

  /** A removal applies only once nothing it takes is still claimed. */
  assertRemoval(path: string, recursive: boolean): void {
    const [left] = this.revokedBy(path, recursive);
    if (left !== undefined) throw reservedInstallClaimError(installStampPath(left));
    if (this.#pending?.(path)) throw new Error(`contents write before preflight: ${path}`);
  }

  /** During `run`, `claims` were revoked in place by this slot for their removal. */
  withRevokedNow<T>(claims: readonly string[], run: () => MaybeSync<T>): MaybeSync<T> {
    for (const claim of claims) this.#revoked.add(claim);
    return always(run, () => this.#revoked.clear());
  }

  /**
   * The claims a removal of `path` takes that this slot revoked, each once, through `claims` (the
   * tree's time kept); whether that removal was the claim itself.
   */
  takeRevoked(path: string, recursive: boolean, claims: Pick<InstallStampClaimIo, 'remove'>) {
    const taken = this.revokedBy(path, recursive).filter((root) =>
      this.#revoked.delete(installStampPath(root)),
    );
    for (const root of taken) claims.remove(root);
    return taken.length > 0 && isInstallStampPath(path);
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
    for (const claim of this.claimsIn(root)) return claim;
    return null;
  }

  *claimsIn(root: string): Generator<string> {
    if (isInstallStampPath(root)) yield root;
    else if (lstatOrNull(this.fs, root)?.isDirectory)
      for (const child of this.children(root)) yield* this.claimsIn(joinPath(root, child.name));
  }

  firstInTransfer(source: string, target: string): string | null {
    if (isInstallStampPath(source)) return source;
    if (isInstallStampPath(target)) return target;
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

/** A script may have installed a project in a directory an install then moves or removes: its claim
 * first. */
export function scriptsOfInstall(
  scripts: PackageScriptStarter,
  execution: Pick<PackageInstallExecution, 'duringScripts' | 'revokeClaims'>,
  fs: FsSync,
): PackageScriptStarter {
  const revokeIn = (path: string) =>
    execution.revokeClaims(new InstallClaimGuard(fs).revokedBy(path, true));
  return {
    ...scripts,
    during: execution.duringScripts,
    rename: async (from, to) => {
      await revokeIn(from);
      await scripts.rename(from, to);
    },
    remove: async (path) => {
      await revokeIn(path);
      await scripts.remove(path);
    },
  };
}

// Every project can reach the entire sandbox through absolute paths, --prefix or a script.
export function assertFreshSandbox(fs: FsSync, root = '/'): void {
  const stamp = new InstallClaimGuard(fs).firstInSubtree(root);
  if (stamp)
    throw new Error(`Original npm requires a new sandbox: npm-client installation at ${stamp}`);
}
