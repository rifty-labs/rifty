import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createVfsCommitCoordinator } from '../../../../packages/workbench/src/glue/vfs-commit-coordinator.ts';
import { collectSnapshot } from '../../../../packages/workbench/src/glue/vfs-snapshot-port.ts';
import { SnapshotFs } from '../../../../packages/workbench/src/workbench/internal/snapshot-fs.ts';
import { createProjectContentController } from '../../../../packages/workbench/src/workbench/project-content.ts';
import type { ProjectDocumentReadEntry } from '../../../../packages/workbench/src/workbench/project-documents.ts';
import { createOwnerVfsAuthority } from '../../../../packages/workbench/src/workers/owner-vfs-authority.ts';
import {
  createPlaygroundFileMutations,
  createPlaygroundProjectMirror,
} from './playground-project-view.ts';

const ROOT = '/.rifty/workbench/projects/explorer';
const OWNER_EPOCH = 'explorer-owner';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function parentOf(path: string): string {
  const separator = path.lastIndexOf('/');
  return separator === 0 ? '/' : path.slice(0, separator);
}

/**
 * Real owner authority + snapshot view + commit coordinator + ProjectFiles;
 * only the worker transport is a direct call. `guestWrite` lands a write the
 * way a guest process does: owner first, then the published snapshot frame.
 */
function createOwnerProjectFiles(seed: Readonly<Record<string, string | null>>) {
  const authority = createOwnerVfsAuthority(new MemoryFsSync(), { ownerEpoch: OWNER_EPOCH });
  authority.mkdirSync(ROOT, { recursive: true });
  const owner = (path: string): string => `${ROOT}${path}`;
  for (const [path, text] of Object.entries(seed)) {
    if (text === null) authority.mkdirSync(owner(path), { recursive: true });
    else {
      authority.mkdirSync(owner(parentOf(path)), { recursive: true });
      authority.writeFileSync(owner(path), encoder.encode(text));
    }
  }
  const snapshots = new SnapshotFs(ROOT);
  snapshots.bindOwner(OWNER_EPOCH, ROOT);
  const publish = (): void => snapshots.update(collectSnapshot(authority, ROOT));
  publish();
  const content = createProjectContentController({
    projectRoot: ROOT,
    snapshots,
    committer: createVfsCommitCoordinator({
      captureOwner: () => ({
        ownerEpoch: OWNER_EPOCH,
        isAlive: () => true,
        closed: new Promise<never>(() => {}),
        applyHostCommit: async (request) => {
          const ack = authority.applyHostCommit(request);
          publish();
          return ack;
        },
        durabilityBarrier: async (treeRevision) => ({
          ownerEpoch: OWNER_EPOCH,
          treeRevision,
          durability: 'durable' as const,
        }),
      }),
      subscribeSnapshots: (listener) => snapshots.subscribeRevisions(listener),
      timeoutMs: 1_000,
    }),
    readVersionedFile: async (path): Promise<ProjectDocumentReadEntry> => {
      const entry = authority.snapshot().entries.find((candidate) => candidate.path === path);
      if (entry?.kind !== 'file') throw new Error(`ENOENT ${path}`);
      return { ...entry, ownerEpoch: OWNER_EPOCH, treeRevision: authority.treeRevision };
    },
    readVersionedDirectory: async (path) =>
      authority
        .snapshot()
        .entries.filter((entry) => parentOf(entry.path) === path)
        .map(({ path: entryPath, kind, size, version }) => ({
          path: entryPath,
          kind,
          size,
          version,
        })),
  });
  return {
    files: content.files,
    /** Owner bytes as text; null when absent, '<dir>' for a directory. */
    read(path: string): string | null {
      if (!authority.existsSync(owner(path))) return null;
      if (authority.statSync(owner(path)).isDirectory) return '<dir>';
      return decoder.decode(authority.readFileBytesSync(owner(path)));
    },
    guestWrite(path: string, text: string): void {
      authority.writeFileSync(owner(path), encoder.encode(text));
      publish();
    },
  };
}

// H01: Explorer "New File" / rename onto an occupied name refuses; nothing is erased.
describe('Explorer create/rename onto an occupied name', () => {
  function explorer(seed: Readonly<Record<string, string | null>>) {
    const owner = createOwnerProjectFiles(seed);
    const mirror = createPlaygroundProjectMirror(owner.files);
    const mutations = createPlaygroundFileMutations(owner.files, mirror, async () => {});
    return { owner, mirror, mutations };
  }

  it('New File on an existing file name keeps its bytes', async () => {
    const { owner, mirror, mutations } = explorer({ '/src/main.ts': 'important contents' });

    await expect(mutations.createFile('/src/main.ts')).rejects.toThrow(/already exists/);

    expect(owner.read('/src/main.ts')).toBe('important contents');
    mirror.dispose();
  });

  it('New File on an existing directory name keeps the directory', async () => {
    const { owner, mirror, mutations } = explorer({ '/src/lib/util.ts': 'util' });

    // Owner already refuses this one (EISDIR) on main: a guard, not the defect.
    await expect(mutations.createFile('/src/lib')).rejects.toThrow();

    expect(owner.read('/src/lib')).toBe('<dir>');
    expect(owner.read('/src/lib/util.ts')).toBe('util');
    mirror.dispose();
  });

  it('rename onto an existing file keeps both files', async () => {
    const { owner, mirror, mutations } = explorer({
      '/src/a.ts': 'source',
      '/src/b.ts': 'other important contents',
    });

    await expect(mutations.renamePath('/src/a.ts', '/src/b.ts')).rejects.toThrow(/already exists/);

    expect(owner.read('/src/a.ts')).toBe('source');
    expect(owner.read('/src/b.ts')).toBe('other important contents');
    mirror.dispose();
  });

  it('rename of a directory onto an existing directory keeps both', async () => {
    const { owner, mirror, mutations } = explorer({ '/src/old': null, '/src/keep': null });

    await expect(mutations.renamePath('/src/old', '/src/keep')).rejects.toThrow(/already exists/);

    expect(owner.read('/src/old')).toBe('<dir>');
    expect(owner.read('/src/keep')).toBe('<dir>');
    mirror.dispose();
  });
});

// H01 fault: the target name is free when the Explorer checks it and taken by a guest
// write (published to the page) before the owner commit. The commit must still refuse.
describe('Explorer create/rename racing a guest write to the target name', () => {
  function racing(seed: Readonly<Record<string, string | null>>, target: string) {
    const owner = createOwnerProjectFiles(seed);
    const mirror = createPlaygroundProjectMirror(owner.files);
    // Fault boundary: the guest write lands during the editor preflight.
    const mutations = createPlaygroundFileMutations(owner.files, mirror, async () => {
      owner.guestWrite(target, 'written by guest');
    });
    return { owner, mirror, mutations };
  }

  it('New File does not truncate a file the guest created meanwhile', async () => {
    const { owner, mirror, mutations } = racing({ '/src/main.ts': 'main' }, '/src/new.ts');
    expect(mirror.existsSync('/src/new.ts')).toBe(false);

    await expect(mutations.createFile('/src/new.ts')).rejects.toThrow(
      'Project path already exists: /src/new.ts',
    );

    expect(owner.read('/src/new.ts')).toBe('written by guest');
    mirror.dispose();
  });

  it('rename does not replace a file the guest created meanwhile', async () => {
    const { owner, mirror, mutations } = racing({ '/src/a.ts': 'source' }, '/src/b.ts');
    expect(mirror.existsSync('/src/b.ts')).toBe(false);

    await expect(mutations.renamePath('/src/a.ts', '/src/b.ts')).rejects.toThrow(
      'Project path already exists: /src/b.ts',
    );

    expect(owner.read('/src/a.ts')).toBe('source');
    expect(owner.read('/src/b.ts')).toBe('written by guest');
    mirror.dispose();
  });
});
