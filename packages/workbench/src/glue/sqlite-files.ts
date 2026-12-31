import { browserGlobals, cpuWaits } from '@riftydev/io/internal/primitives';
import type { KernelSyncApi } from '@riftydev/kernel';
import { assertGuestAlive, atGuestDeath } from '@riftydev/kernel/internal';
import { setSqliteFileHost } from '@riftydev/net/sqlite/engine';
import { type SqliteFileHost, setBetterSqliteFiles } from '@riftydev/runtime-js/internal';
import { linkView, syncMirror } from '@riftydev/vfs/internal';
import { createGuestLayout } from '../workers/guest-layout.ts';
import { sqliteControl } from './sqlite-owner.ts';

/** A program's database files over `send`, its way to the owner's table. */
export function sqliteHost(send: SqliteFileHost['control']): SqliteFileHost & { closeAll(): void } {
  const fs = syncMirror();
  const links = linkView(fs);
  const open = new Map<number, string>();
  let pause: Int32Array | undefined;
  return {
    sleep(us) {
      // Without isolation a realm may not make a SharedArrayBuffer, and may sleep on this one.
      pause ??= new Int32Array(
        new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer,
      );
      const cell = pause;
      cpuWaits(false, () => Atomics.wait(cell, 0, 0, us / 1000));
    },
    fs,
    canonical: (path) =>
      links.canonical(path.startsWith('/') ? path : `${globalThis.process.cwd()}/${path}`, true),
    control(request) {
      assertGuestAlive();
      const reply = send(request);
      if (request.op === 'open') open.set(reply as number, request.path);
      else if (request.op === 'close') open.delete(request.id);
      return reply;
    },
    closeAll() {
      for (const [id, path] of open) send({ op: 'close', path, id });
      open.clear();
    },
  };
}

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
  const host = sqliteHost(sqliteControl(call, layout));
  // Its files close as it dies: a child waits for a lock it held.
  atGuestDeath(host.closeAll);
  setSqliteFileHost(host);
  setBetterSqliteFiles(() => host);
}
