import { type KernelSyncApi, getKernelDispatcher } from '@riftydev/kernel';
import { setSqliteFileHost } from '@riftydev/net/sqlite/engine';
import { syncMirror } from '@riftydev/vfs';
import { linkView } from '@riftydev/vfs/internal';
import { createGuestLayout, resolveGuestPath } from '../workers/guest-layout.ts';
import { sqliteControl } from './sqlite-owner.ts';

// Only the upstream file relays used by the pager. No spawn, guest callbacks
// or SQLite execution in this realm while SQLite's busy handler is on stack.
const relays = new Set([
  'sqlite.file',
  'fs.statOrNull',
  'fs.stat',
  'fs.exists',
  'fs.readChunk',
  'fs.writeRange',
  'fs.rm',
  'fs.fsync',
  'fs.lstat',
  'fs.readlink',
]);

export function installSqliteFiles(
  call: KernelSyncApi['call'],
  remoteFsRoot?: string,
  publicRoot?: string,
) {
  if (!globalThis.crossOriginIsolated) return;
  const layout =
    remoteFsRoot && publicRoot ? createGuestLayout(publicRoot, remoteFsRoot) : undefined;
  const fs = syncMirror();
  const links = linkView(fs);
  const control = sqliteControl(call);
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
    control(req) {
      if (!layout) return control(req);
      const resolved = resolveGuestPath(layout, req.path);
      if (resolved.kind !== 'mount') throw Error('Unmapped SQLite path');
      return control({ ...req, path: resolved.owner });
    },
  });
}
