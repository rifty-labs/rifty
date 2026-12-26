import { browserGlobals, cpuWaits } from '@riftydev/io/internal/primitives';
import type { KernelSyncApi } from '@riftydev/kernel';
import { assertGuestAlive, atGuestDeath } from '@riftydev/kernel/internal';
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
  const send = sqliteControl(call, layout);
  const open = new Map<number, string>();
  // Its files close as it dies: a child waits for a lock it held.
  atGuestDeath(() => {
    for (const [id, path] of open) send({ op: 'close', path, id });
  });
  const control: typeof send = (request) => {
    assertGuestAlive();
    const reply = send(request);
    if (request.op === 'open') open.set(reply as number, request.path);
    else if (request.op === 'close') open.delete(request.id);
    return reply;
  };
  const pause = new Int32Array(new SharedArrayBuffer(4));
  setSqliteFileHost({
    sleep(us) {
      cpuWaits(false, () => Atomics.wait(pause, 0, 0, us / 1000));
    },
    fs,
    canonical: (path) =>
      links.canonical(path.startsWith('/') ? path : `${globalThis.process.cwd()}/${path}`, true),
    control,
  });
}
