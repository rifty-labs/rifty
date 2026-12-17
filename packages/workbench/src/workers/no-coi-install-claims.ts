import { type FsSync, OpfsFsSync, type Vfs } from '@riftydev/vfs';
import { InstallMirrorVfs } from '../glue/install-mirror-vfs.ts';
import { createInstallStampAuthority } from '../glue/install-stamp-authority.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import type { createInstallClaimFs } from './install-claim-fs.ts';

export type NoCoiInstallClaims = ReturnType<typeof createNoCoiInstallClaims>;

/** What an install needs besides the installer: its filesystem and the stamp authority. */
export function createNoCoiInstallClaims(
  raw: FsSync,
  native: Vfs,
  guarded: ReturnType<typeof createInstallClaimFs>,
) {
  return Object.freeze({
    installerVfs: new InstallMirrorVfs(raw instanceof OpfsFsSync ? raw : undefined, native),
    stamps: createInstallStampAuthority({
      runtimeTier: 'no-coi',
      vfs: new SyncMirrorVfs(),
      fsSync: guarded.fs,
      claimIo: guarded.claims,
    }),
  });
}
