import {
  TARBALL_CACHE_ROOT,
  planShadowSubstitutionsFromLockfile,
} from '@riftydev/npm-client/installed';
import type { ShadowRuntimeTier } from '@riftydev/shadow-registry/internal';
import type { PersistFailureReport } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { assertPreparedDependencySnapshot } from './dep-snapshot-preparation.ts';
import { type DepSnapshot, prepareDepSnapshotForRuntimeTier } from './dep-snapshot.ts';
import {
  type WorkspaceOverlayFs,
  prepareWorkspaceArchiveOverlay,
} from './workspace-archive-overlay.ts';
import { decodeWorkspaceArchive, prepareWorkspaceArchiveImport } from './workspace-archive.ts';

const enc = new TextEncoder();

/** Full producer validation/preflight has no filesystem or install-claim effects. */
export async function prepareDepSnapshotApplication(
  fs: WorkspaceOverlayFs,
  root: string,
  source: DepSnapshot,
  options: {
    readonly conflict: 'error' | 'overwrite';
    readonly runtimeTier?: ShadowRuntimeTier;
    readonly onProgress?: (written: number, total: number) => void;
    readonly preflightRoot?: string;
    readonly flush: () => Promise<PersistFailureReport | undefined>;
  },
) {
  const snapshot = await prepareDepSnapshotForRuntimeTier(source, options.runtimeTier);
  // Validate original legacy schema/paths before composing disjoint decoded namespaces.
  const nodeModules = decodeWorkspaceArchive(snapshot.nodeModules, {
    root: joinPath(root, 'node_modules'),
    rebase: true,
  });
  assertPreparedDependencySnapshot(snapshot, nodeModules);
  const project = decodeWorkspaceArchive(
    {
      version: 1,
      root: '/workspace',
      files: [
        { path: 'package.json', encoding: 'bytes', content: enc.encode(snapshot.packageJsonText) },
        { path: 'package-lock.json', encoding: 'bytes', content: enc.encode(snapshot.lockfile) },
      ],
      directories: ['node_modules'],
    },
    { root, rebase: true },
  );
  const overlay = prepareWorkspaceArchiveOverlay(
    fs,
    {
      root: project.root,
      files: [...project.files, ...nodeModules.files],
      // node_modules itself: the snapshot's root mode, when it states one.
      directories: [
        ...project.directories.map((dir) =>
          dir.target === nodeModules.root && nodeModules.rootMode !== undefined
            ? { ...dir, mode: nodeModules.rootMode }
            : dir,
        ),
        ...nodeModules.directories,
      ],
      links: nodeModules.links,
    },
    options,
  );
  // npm's record is of the tree before; the snapshot may bring its own.
  const record = joinPath(nodeModules.root, '.package-lock.json');
  const cache =
    snapshot.version === 5
      ? undefined
      : prepareWorkspaceArchiveImport(fs, snapshot.tarballCache, {
          root: TARBALL_CACHE_ROOT,
          replace: false,
        });
  const shadowPlan = planShadowSubstitutionsFromLockfile(
    snapshot.lockfile.length === 0
      ? { lockfileVersion: 3, packages: {} }
      : (JSON.parse(snapshot.lockfile) as unknown),
  );
  return {
    packages: snapshot.packages,
    packageJsonText: snapshot.packageJsonText,
    shadowPlan,
    intents: [...overlay.intents, { kind: 'rm', path: record } as const],
    async prepareCache() {
      if (!cache) return;
      cache.apply();
      const report = await options.flush();
      if (report !== undefined && report.total > 0)
        throw new Error('Snapshot replay cache persistence failed');
    },
    async apply() {
      if (fs.statSyncOrNull(record)) fs.rmSync(record, { force: true });
      overlay.apply();
    },
  };
}
