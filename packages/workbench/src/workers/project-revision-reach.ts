import {
  SNAPSHOT_EXCLUDE_DIRS,
  collectFileUpdate,
  collectSnapshot,
} from '../glue/vfs-snapshot-port.ts';
import type {
  ProjectVfsAppliedMutation,
  ProjectVfsStateMessage,
} from '../workbench/project-vfs-protocol.ts';
import {
  type OwnerVfsAppliedMutation,
  type OwnerVfsAppliedRevision,
  containsPath,
} from './owner-vfs-applied-journal.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

function intersectsPath(left: string, right: string): boolean {
  return containsPath(left, right) || containsPath(right, left);
}

function projectMutation(
  projectRoot: string,
  treeRevision: number,
  mutation: OwnerVfsAppliedMutation,
): ProjectVfsAppliedMutation | null {
  switch (mutation.kind) {
    case 'rename':
      if (
        containsPath(projectRoot, mutation.sourcePath) &&
        containsPath(projectRoot, mutation.targetPath)
      ) {
        return Object.freeze({ treeRevision, ...mutation });
      }
      return intersectsPath(projectRoot, mutation.sourcePath) ||
        intersectsPath(projectRoot, mutation.targetPath)
        ? Object.freeze({ kind: 'reset', treeRevision, rootPath: projectRoot })
        : null;
    case 'remove':
      if (containsPath(projectRoot, mutation.path)) {
        return Object.freeze({ treeRevision, ...mutation });
      }
      return containsPath(mutation.path, projectRoot)
        ? Object.freeze({ kind: 'reset', treeRevision, rootPath: projectRoot })
        : null;
    case 'reset':
      if (containsPath(projectRoot, mutation.rootPath)) {
        return Object.freeze({ treeRevision, ...mutation });
      }
      return containsPath(mutation.rootPath, projectRoot)
        ? Object.freeze({ kind: 'reset', treeRevision, rootPath: projectRoot })
        : null;
  }
}

function projectMutations(
  projectRoot: string,
  records: readonly OwnerVfsAppliedRevision[],
): readonly ProjectVfsAppliedMutation[] {
  const mutations: ProjectVfsAppliedMutation[] = [];
  for (const record of records) {
    for (const mutation of record.mutations) {
      const mapped = projectMutation(projectRoot, record.treeRevision, mutation);
      if (mapped !== null) mutations.push(mapped);
    }
  }
  return Object.freeze(mutations);
}

const EXCLUDED = new Set(SNAPSHOT_EXCLUDE_DIRS);

/** `collectSnapshot` reads the subtree at `path`: the root or an ancestor of it, or a path inside
 * not below a top-level excluded directory (a nested one still bumps its ancestors' versions). */
function snapshotReads(projectRoot: string, path: string): boolean {
  if (containsPath(path, projectRoot)) return true;
  if (!containsPath(projectRoot, path)) return false;
  const segments = path.slice(projectRoot.length + 1).split('/');
  return segments.length === 1 || !EXCLUDED.has(segments[0] as string);
}

/** ADR-0599 and ADR-0611. Only one applied path contiguous with the page can stand
 * for the entire change. A hidden or recovered revision breaks that proof. */
export function projectState(
  authority: OwnerVfsAuthority,
  projectRoot: string,
  fromTreeRevision: number,
  records: readonly OwnerVfsAppliedRevision[],
  mode: 'force' | 'guarded' | 'background',
): ProjectVfsStateMessage | null {
  const mutations = projectMutations(projectRoot, records);
  if (
    mode !== 'force' &&
    mutations.length === 0 &&
    !records.some(
      (record) =>
        record.paths === null || record.paths.some((path) => snapshotReads(projectRoot, path)),
    )
  ) {
    return null;
  }
  const record = records.length === 1 ? records[0] : undefined;
  const path =
    mode === 'guarded' &&
    record?.treeRevision === fromTreeRevision + 1 &&
    record.mutations.length === 0 &&
    record.paths?.length === 1
      ? record.paths[0]
      : undefined;
  const update = path === undefined ? null : collectFileUpdate(authority, projectRoot, path);
  return {
    type: 'workbench:project-vfs-state',
    fromTreeRevision,
    mutations,
    frame: update ?? collectSnapshot(authority, projectRoot),
  };
}
