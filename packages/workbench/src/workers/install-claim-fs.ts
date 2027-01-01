import type { FlushOptions, FsSync, PersistFailureReport } from '@riftydev/vfs';
import { VfsError, dirname, layeredFile } from '@riftydev/vfs/internal';
import type { InstallStampClaimIo } from '../glue/install-stamp-authority.ts';
import { installStampPath, installTreeDir, isInstallStampPath } from '../glue/install-stamp.ts';
import {
  InstallClaimGuard,
  applyCopyEntry,
  canonicalClaimGuardPath,
  reservedInstallClaimError,
} from './install-claim-guard.ts';
import { claimsKeepingTreeTime } from './install-claim-time.ts';

export interface InstallClaimFs extends FsSync {
  loadFixture(files: Readonly<Record<string, string>>): void;
  flush(options?: FlushOptions): Promise<PersistFailureReport | undefined>;
  fence(): Promise<void>;
}

/**
 * Construction-only capability; guest FsSync never receives raw claim writes. Over the realm's
 * store (ADR-0596): links pass through unfollowed, so the realm's view checks each followed path.
 */
export function createInstallClaimFs(raw: FsSync): {
  readonly fs: InstallClaimFs;
  readonly claims: InstallStampClaimIo;
} {
  const guard = new InstallClaimGuard(raw);
  const guardedPath = (path: string): string => {
    guard.assertPaths([path]);
    return canonicalClaimGuardPath(path);
  };
  const canonicalRoot = (root: string): string => {
    if (canonicalClaimGuardPath(root) !== root)
      throw new Error(`install-stamp claim root must be canonical; got: '${root}'`);
    return root;
  };
  /** The claims of trees about to go, before their bytes: a tree half gone must not be trusted. */
  const revokeIn = (path: string): void => {
    for (const root of guard.revokedBy(path, true)) claims.remove(root);
  };
  const fs: InstallClaimFs = {
    loadFixture(files) {
      guard.assertPaths(Object.keys(files));
      for (const [path, content] of Object.entries(files)) {
        const normalized = canonicalClaimGuardPath(path);
        fs.mkdirSync(dirname(normalized), { recursive: true });
        fs.writeFileSync(normalized, new TextEncoder().encode(content));
      }
    },
    openFileSync: (path) =>
      layeredFile(raw.openFileSync(path), {
        change: (at, kind, run) => {
          if (kind !== 'chmod') guard.assertPaths([at]);
          return run();
        },
      }),
    existsSync: raw.existsSync.bind(raw),
    readFileBytesSync: (path) => new Uint8Array(raw.readFileBytesSync(path)),
    readFileRangeSync: (path, position, length) =>
      new Uint8Array(raw.readFileRangeSync(path, position, length)),
    readdirSync: raw.readdirSync.bind(raw),
    statSync: raw.statSync.bind(raw),
    statSyncOrNull: raw.statSyncOrNull.bind(raw),
    lstatSync: raw.lstatSync.bind(raw),
    readlinkSync: raw.readlinkSync.bind(raw),
    realpathSync: raw.realpathSync.bind(raw),
    writeFileSync(path, data, mode) {
      raw.writeFileSync(guardedPath(path), data, mode);
    },
    symlinkSync(target, path) {
      raw.symlinkSync(target, guardedPath(path));
    },
    chmodSync(path, mode) {
      raw.chmodSync(canonicalClaimGuardPath(path), mode);
    },
    lutimesSync(path, atime, mtime) {
      raw.lutimesSync(guardedPath(path), atime, mtime);
    },
    writeFileRangeSync: (path, data, position) =>
      raw.writeFileRangeSync(guardedPath(path), data, position),
    syncFile: (path) => raw.syncFile(path),
    mkdirSync(path, options) {
      raw.mkdirSync(guardedPath(path), options);
    },
    rmSync(path, options) {
      const normalized = canonicalClaimGuardPath(path);
      const revoked = guard.revokedBy(normalized, options.recursive === true);
      for (const root of revoked) claims.remove(root);
      // The claim itself: its revocation was its removal.
      if (revoked.length > 0 && isInstallStampPath(normalized)) return;
      raw.rmSync(normalized, options);
    },
    utimes(path, atime, mtime) {
      raw.utimes(guardedPath(path), atime, mtime);
    },
    copyFileSync(source, target) {
      const from = canonicalClaimGuardPath(source);
      const to = canonicalClaimGuardPath(target);
      guard.assertCopy(from, to);
      raw.copyFileSync(from, to);
    },
    cpSync(source, target, options = {}) {
      const from = guardedPath(source);
      const to = guardedPath(target);
      const stat = raw.lstatSync(from);
      if (!stat.isDirectory) {
        applyCopyEntry(fs, {
          source: from,
          target: to,
          kind: stat.isSymbolicLink ? 'link' : 'file',
        });
        return;
      }
      if (!options.recursive) throw new VfsError('EISDIR', source);
      if (to === from || to.startsWith(`${from}/`) || from === '/')
        throw new VfsError('EINVAL', source);
      for (const entry of guard.copyPlan(from, to)) applyCopyEntry(fs, entry);
    },
    renameSync(source, target) {
      const from = guardedPath(source);
      const to = guardedPath(target);
      if (from !== to) {
        revokeIn(from);
        const forged = guard.firstInTransfer(from, to);
        if (forged) throw reservedInstallClaimError(forged);
      }
      raw.renameSync(from, to);
    },
    async flush(options) {
      return await (raw as FsSync & { flush?: InstallClaimFs['flush'] }).flush?.(options);
    },
    async fence() {
      await (raw as FsSync & { fence?: () => Promise<void> }).fence?.();
    },
  };
  function readInstallStampClaim(root: string): Uint8Array | null {
    const path = installStampPath(canonicalRoot(root));
    return raw.existsSync(path) ? new Uint8Array(raw.readFileBytesSync(path)) : null;
  }
  function writeInstallStampClaim(
    root: string,
    data: Uint8Array,
    options: { readonly mkdirTree: boolean },
  ): void {
    canonicalRoot(root);
    if (options.mkdirTree) fs.mkdirSync(installTreeDir(root), { recursive: true });
    raw.writeFileSync(installStampPath(root), new Uint8Array(data));
  }
  function removeInstallStampClaim(root: string): void {
    raw.rmSync(installStampPath(canonicalRoot(root)), { recursive: true, force: true });
  }
  const claims = claimsKeepingTreeTime(raw, {
    read: readInstallStampClaim,
    write: writeInstallStampClaim,
    remove: removeInstallStampClaim,
  });
  return Object.freeze({ fs, claims });
}
