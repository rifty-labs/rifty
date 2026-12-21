import type { PersistOperation } from './opfs-drain-scheduler.ts';
import type { IndexEntry } from './opfs-preload.ts';
import type { ReplicaImage, ReplicaRecord } from './opfs-replica-types.ts';
import { dirnameNormalized } from './path.ts';

/** O(|subtree|) DFS walk over `entry.children`, returning parents before children. */
export function collectSubtreePaths(
  index: ReadonlyMap<string, IndexEntry>,
  root: string,
): string[] {
  const result: string[] = [];
  const visit = (path: string): void => {
    result.push(path);
    const entry = index.get(path);
    if (entry?.kind === 'dir' && entry.children && entry.children.size > 0) {
      const prefix = path === '/' ? '/' : `${path}/`;
      for (const name of entry.children) visit(`${prefix}${name}`);
    }
  };
  if (index.has(root)) visit(root);
  return result;
}

/** Captures deduplicated final-state replica delta records for a coalesced batch. */
export function captureReplicaBatchRecords(
  operations: readonly PersistOperation[],
  index: ReadonlyMap<string, IndexEntry>,
  imageOf: (path: string) => ReplicaImage,
): readonly ReplicaRecord[] {
  const touched = new Set<string>();
  const removed = new Set<string>();
  for (const operation of operations) {
    for (const path of operation.paths) {
      touched.add(path);
      if (operation.op === 'rm' || operation.op === 'rename' || !index.has(path)) {
        removed.add(path);
      }
    }
  }
  const roots = new Set<string>();
  for (const path of [...removed].sort((a, b) => a.length - b.length)) {
    let parent = path;
    let covered = false;
    for (;;) {
      if (roots.has(parent)) {
        covered = true;
        break;
      }
      if (parent === '/') break;
      parent = dirnameNormalized(parent);
    }
    if (!covered) roots.add(path);
  }
  const current = new Set<string>();
  for (const path of touched) {
    if (!index.has(path)) continue;
    let parent = path;
    for (;;) {
      if (current.has(parent)) break;
      current.add(parent);
      if (parent === '/') break;
      parent = dirnameNormalized(parent);
    }
  }
  const records: ReplicaRecord[] = [];
  for (const path of roots) records.push({ kind: 'delete', path });
  const sortedCurrent = [...current].sort(
    (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0),
  );
  for (const path of sortedCurrent) records.push(imageOf(path));
  return records;
}
