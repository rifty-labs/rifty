import type { KernelSyncApi } from '@riftydev/kernel';
import { setSqliteFileHost } from '@riftydev/net/sqlite/engine';
import { syncMirror } from '@riftydev/vfs';
import { linkView } from '@riftydev/vfs/internal';
import { createGuestLayout, resolveGuestPath } from '../workers/guest-layout.ts';
import { sqliteControl } from './sqlite-owner.ts';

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
  setSqliteFileHost({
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
