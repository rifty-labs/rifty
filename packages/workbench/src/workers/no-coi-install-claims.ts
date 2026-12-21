import type { FsSync, OpfsFsSync, Vfs } from '@riftydev/vfs';
import { InstallMirrorVfs } from '../glue/install-mirror-vfs.ts';
import { createInstallStampAuthority } from '../glue/install-stamp-authority.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import type { createInstallClaimFs } from './install-claim-fs.ts';

export type NoCoiInstallClaims = ReturnType<typeof createNoCoiInstallClaims>;

/** The OPFS store's own check, read off the store: no OPFS code here, a composition may leave it out. */
function persistence(raw: FsSync): Pick<OpfsFsSync, 'isPersistenceClean'> | undefined {
  const store = raw as Partial<Pick<OpfsFsSync, 'isPersistenceClean'>>;
  return typeof store.isPersistenceClean === 'function'
    ? (store as Pick<OpfsFsSync, 'isPersistenceClean'>)
    : undefined;
}

/** What an install needs besides the installer: its filesystem and the stamp authority. */
export function createNoCoiInstallClaims(
  raw: FsSync,
  native: Vfs,
  guarded: ReturnType<typeof createInstallClaimFs>,
) {
  return Object.freeze({
    installerVfs: new InstallMirrorVfs(persistence(raw), native),
    stamps: createInstallStampAuthority({
      runtimeTier: 'no-coi',
      vfs: new SyncMirrorVfs(),
      fsSync: guarded.fs,
      claimIo: guarded.claims,
    }),
  });
}
