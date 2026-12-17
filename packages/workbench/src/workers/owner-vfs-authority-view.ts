import { NotImplementedError } from '@riftydev/vfs';
import { type LinkResolvingFsSync, linkView } from '@riftydev/vfs/internal';
import type { MutationView } from '../glue/package-mutation-executor.ts';
import { type GuestLayout, ownerToGuestPath, resolveGuestPath } from './guest-layout.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

type FollowingOwnerAuthority = OwnerVfsAuthority & { readonly mutationView: MutationView };

/**
 * `authority` whose FsSync members follow links through `view` (a link view over it that reads a
 * guest's link in the guest namespace, ADR-0596 §2), for owner code reading project paths
 * (package state). Its own members are the authority's. A guest-facing store (the terminal
 * namespace, sync RPC) takes the authority itself: links unresolved.
 */
export function followingOwnerAuthority(
  authority: OwnerVfsAuthority,
  view: LinkResolvingFsSync,
  currentLayout?: () => GuestLayout | null,
): FollowingOwnerAuthority {
  return Object.freeze({
    mutationView: {
      lstatSync: (path) => authority.lstatSync(path),
      canonical(path, follow, missingTail) {
        try {
          return view.canonical(path, follow, missingTail);
        } catch (error) {
          // The owner cannot translate a walk across a virtual ancestor or a mapped '..'.
          // Walk in the guest itself and map the landing back (ADR-0596 §2).
          if (
            !(error instanceof NotImplementedError) ||
            (error.feature !== 'vfs.links.realm-target-dotdot' &&
              error.feature !== 'vfs.links.realm-target-unbacked')
          )
            throw error;
          const layout = currentLayout?.();
          if (!layout) throw error;
          const guest = ownerToGuestPath(layout, path);
          if (guest === null) throw error;
          const links = linkView(new ProjectTerminalFsSync(authority, layout));
          const landed = resolveGuestPath(layout, links.canonical(guest, follow, missingTail));
          if (landed.kind !== 'mount') throw error;
          return landed.owner;
        }
      },
    },
    get ownerEpoch() {
      return authority.ownerEpoch;
    },
    get treeRevision() {
      return authority.treeRevision;
    },
    existsSync: (path) => view.existsSync(path),
    readFileBytesSync: (path) => view.readFileBytesSync(path),
    readFileRangeSync: (path, position, length) => view.readFileRangeSync(path, position, length),
    writeFileSync: (path, data, mode) => view.writeFileSync(path, data, mode),
    writeFileRangeSync: (path, data, position) => view.writeFileRangeSync(path, data, position),
    syncFile: (path) => view.syncFile(path),
    readdirSync: (path) => view.readdirSync(path),
    mkdirSync: (path, options) => view.mkdirSync(path, options),
    rmSync: (path, options) => view.rmSync(path, options),
    statSync: (path) => view.statSync(path),
    statSyncOrNull: (path) => view.statSyncOrNull(path),
    utimes: (path, atime, mtime) => view.utimes(path, atime, mtime),
    copyFileSync: (source, target) => view.copyFileSync(source, target),
    cpSync: (source, target, options) => view.cpSync(source, target, options),
    renameSync: (source, target) => view.renameSync(source, target),
    lstatSync: (path) => view.lstatSync(path),
    readlinkSync: (path) => view.readlinkSync(path),
    symlinkSync: (target, path) => view.symlinkSync(target, path),
    chmodSync: (path, mode) => view.chmodSync(path, mode),
    lutimesSync: (path, atime, mtime) => view.lutimesSync(path, atime, mtime),
    realpathSync: (path) => view.realpathSync(path),
    versionOf: (path) => authority.versionOf(path),
    snapshot: () => authority.snapshot(),
    validateHostCommit: (request) => authority.validateHostCommit(request),
    applyHostCommit: (request) => authority.applyHostCommit(request),
    admitHostCommit: (request, execute, publish) =>
      authority.admitHostCommit(request, execute, publish),
    assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
    flush: (options) => authority.flush(options),
    fence: async () => authority.fence?.(),
  } satisfies FollowingOwnerAuthority);
}
