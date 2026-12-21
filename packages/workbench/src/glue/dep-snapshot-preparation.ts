import { dirname } from '@riftydev/vfs/internal';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { planPackageInstallFiles } from '../workers/package-install-finalizer.ts';
import type { DepSnapshot } from './dep-snapshot.ts';
import type { DecodedWorkspaceArchive } from './workspace-archive.ts';

/**
 * Validate only incoming bytes; preparing a live overlay could alter untargeted saved files.
 * `nodeModules`: `snapshot.nodeModules` decoded, its paths and collisions checked. The throwaway
 * tree holds the lock, every directory and link; a file's bytes land there when the check first
 * reads its path. Writing every file gave the same answer at the cost of the whole payload.
 */
export function assertPreparedDependencySnapshot(
  snapshot: DepSnapshot,
  nodeModules: DecodedWorkspaceArchive,
): void {
  const { fsSync } = createMemoryFs();
  const root = '/snapshot';
  const at = (target: string) => `${root}/node_modules${target.slice(nodeModules.root.length)}`;
  fsSync.mkdirSync(`${root}/node_modules`, { recursive: true });
  const encoder = new TextEncoder();
  fsSync.writeFileSync(`${root}/package.json`, encoder.encode(snapshot.packageJsonText));
  if (snapshot.lockfile.length > 0)
    fsSync.writeFileSync(`${root}/package-lock.json`, encoder.encode(snapshot.lockfile));
  const made = new Set<string>();
  const mkdir = (dir: string): void => {
    if (made.has(dir)) return;
    made.add(dir);
    fsSync.mkdirSync(dir, { recursive: true });
  };
  const unread = new Map<string, Uint8Array>();
  for (const file of nodeModules.files) {
    const path = at(file.target);
    mkdir(dirname(path));
    unread.set(path, file.content);
  }
  for (const dir of nodeModules.directories) mkdir(at(dir.target));
  for (const entry of nodeModules.links) {
    const path = at(entry.target);
    mkdir(dirname(path));
    fsSync.symlinkSync(entry.link, path);
  }
  // This store follows no link (a read through one is ELINK): a read reaches only its own path.
  const land = (path: string): void => {
    const bytes = unread.get(path);
    if (bytes === undefined) return;
    unread.delete(path);
    fsSync.writeFileSync(path, bytes);
  };
  const changes = planPackageInstallFiles({
    root,
    fs: {
      existsSync(path) {
        land(path);
        return fsSync.existsSync(path);
      },
      readFileBytesSync(path) {
        land(path);
        return fsSync.readFileBytesSync(path);
      },
    },
  });
  if (changes.length > 0) {
    throw new Error(
      `Dependency snapshot requires installed-file preparation; rebake before apply: ${changes
        .map(({ path }) => path.slice(root.length))
        .join(', ')}`,
    );
  }
}
