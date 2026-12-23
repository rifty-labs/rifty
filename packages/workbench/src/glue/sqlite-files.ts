import { type KernelSyncApi, getKernelDispatcher } from '@riftydev/kernel';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { setSqliteFileHost } from '@riftydev/net/sqlite/engine';
import { FS_METHODS } from '@riftydev/runtime-js/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { createGuestLayout } from '../workers/guest-layout.ts';
import { sqliteControl } from './sqlite-owner.ts';

// Upstream file relays: the child holding the lock may do any file work before it commits. No
// spawn, guest callbacks or SQLite execution in this realm while SQLite's busy handler is on stack.
const relays = new Set<string>(['sqlite.file', ...Object.values(FS_METHODS)]);

export function installSqliteFiles(
  call: KernelSyncApi['call'],
  remoteFsRoot?: string,
  publicRoot?: string,
  originalNpm = false,
) {
  if (!globalThis.crossOriginIsolated) return;
  const layout =
    remoteFsRoot && publicRoot
      ? createGuestLayout(publicRoot, remoteFsRoot, originalNpm)
      : undefined;
  const fs = syncMirror();
  const links = linkView(fs);
  const control = sqliteControl(
    (method, request) => {
      assertGuestAlive();
      return call(method, request);
    },
    undefined,
    layout,
  );
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const dispatcher = getKernelDispatcher();
  setSqliteFileHost({
    sleep(us) {
      const end = performance.now() + us / 1000;
      while (dispatcher.getAttachmentCount() > 0) {
        dispatcher.pumpAttached(relays, end);
        const left = end - performance.now();
        if (left <= 0) return;
        Atomics.wait(pause, 0, 0, Math.min(1, left));
      }
      Atomics.wait(pause, 0, 0, Math.max(0, end - performance.now()));
    },
    fs,
    canonical: (path) =>
      links.canonical(path.startsWith('/') ? path : `${globalThis.process.cwd()}/${path}`, true),
    control,
  });
}
