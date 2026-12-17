import { isInstallStampPath } from '../glue/install-stamp.ts';
import {
  SNAPSHOT_EXCLUDE_DIRS,
  collectDirVersions,
  collectFileUpdate,
  collectSnapshot,
} from '../glue/vfs-snapshot-port.ts';
import { excludedPathAncestors } from '../workbench/project-vfs-contract.ts';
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

/** Bounded journal reach proves every parent is a directory. Creating, moving or
 * removing the excluded directory itself would name it (or a higher ancestor). */
function changedAncestors(root: string, records: readonly OwnerVfsAppliedRevision[]) {
  const ancestors = new Set<string>();
  for (const record of records) {
    if (record.paths === null) return null;
    for (const path of record.paths) {
      // Private claim revisions deliberately preserve ancestor versions.
      if (isInstallStampPath(path)) return null;
      const visible = excludedPathAncestors(root, path);
      if (visible === null) return null;
      for (const dir of visible) ancestors.add(dir);
    }
  }
  return ancestors.size > 0 ? ancestors : null;
}

/** ADR-0599 and ADR-0611. Unpublished or recovered revisions break incremental delivery. */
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
  let update: ProjectVfsStateMessage['frame'] | null = null;
  if (
    mode === 'guarded' &&
    records.every((record, index) => record.treeRevision === fromTreeRevision + index + 1) &&
    !mutations.some((mutation) => mutation.kind === 'reset')
  ) {
    const record = records.length === 1 ? records[0] : undefined;
    if (record?.mutations.length === 0 && record.paths?.length === 1) {
      update = collectFileUpdate(authority, projectRoot, record.paths[0] as string);
    }
    if (update === null) {
      const ancestors = changedAncestors(projectRoot, records);
      if (ancestors) update = collectDirVersions(authority, projectRoot, ancestors);
    }
  }
  return {
    type: 'workbench:project-vfs-state',
    fromTreeRevision,
    mutations,
    frame: update ?? collectSnapshot(authority, projectRoot),
  };
}
