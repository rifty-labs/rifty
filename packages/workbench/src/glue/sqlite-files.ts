import { browserGlobals } from '@riftydev/io/internal/primitives';
import type { KernelSyncApi } from '@riftydev/kernel';
import { setSqliteFileHost } from '@riftydev/net/sqlite/engine';
import { syncMirror } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { createGuestLayout } from '../workers/guest-layout.ts';
import { sqliteControl } from './sqlite-owner.ts';

export function installSqliteFiles(
  call: KernelSyncApi['call'],
  remoteFsRoot?: string,
  publicRoot?: string,
  originalNpm = false,
) {
  if (!browserGlobals().crossOriginIsolated) return;
  const layout =
    remoteFsRoot && publicRoot
      ? createGuestLayout(publicRoot, remoteFsRoot, originalNpm)
      : undefined;
  const fs = syncMirror();
  const links = linkView(fs);
  const control = sqliteControl(call, layout);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  setSqliteFileHost({
    sleep(us) {
      Atomics.wait(pause, 0, 0, us / 1000);
    },
    fs,
    canonical: (path) =>
      links.canonical(path.startsWith('/') ? path : `${globalThis.process.cwd()}/${path}`, true),
    control,
  });
}
