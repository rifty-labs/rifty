import { expect, it, onTestFinished, vi } from 'vitest';
import { createPlaygroundProjectMirror } from '../../apps/playground/src/adapters/playground-project-view.ts';
import { readChildren } from '../../apps/playground/src/glue/file-tree.ts';
import { MemoryFsSync } from '../../packages/vfs/src/internal/index.ts';
import { createVfsCommitCoordinator } from '../../packages/workbench/src/glue/vfs-commit-coordinator.ts';
import {
  collectFileUpdate,
  collectSnapshot,
} from '../../packages/workbench/src/glue/vfs-snapshot-port.ts';
import { SnapshotFs } from '../../packages/workbench/src/workbench/internal/snapshot-fs.ts';
import { createProjectContentController } from '../../packages/workbench/src/workbench/project-content.ts';
import { createOwnerVfsAuthority } from '../../packages/workbench/src/workers/owner-vfs-authority.ts';

const root = '/project';

function explorer(snapshots = new SnapshotFs(root)) {
  const owner = createOwnerVfsAuthority(new MemoryFsSync(), { ownerEpoch: 'explorer' });
  owner.mkdirSync('/project/src/z', { recursive: true });
  owner.writeFileSync('/project/src/a', new Uint8Array());
  owner.writeFileSync('/project/src/A', new Uint8Array());
  owner.symlinkSync('z', '/project/src/Link');
  snapshots.bindOwner(owner.ownerEpoch);
  const initial = collectSnapshot(owner, root);
  snapshots.update(initial);

  function unexpectedIO(): never {
    throw new Error('Explorer listing must use published metadata only');
  }
  const project = createProjectContentController({
    projectRoot: root,
    snapshots,
    committer: createVfsCommitCoordinator({
      captureOwner: unexpectedIO,
      subscribeSnapshots: (listener) => snapshots.subscribeRevisions(listener),
      timeoutMs: 1000,
    }),
    readVersionedDirectory: unexpectedIO,
    readVersionedFile: unexpectedIO,
  });
  const mirror = createPlaygroundProjectMirror(project.files);
  onTestFinished(async () => {
    mirror.dispose();
    await project.close();
  });
  return { mirror, owner, snapshots, initial };
}

it('opens the current tree synchronously with one owner metadata listing', () => {
  const snapshots = new SnapshotFs(root);
  const listings = vi.spyOn(snapshots, 'entries');
  onTestFinished(() => listings.mockRestore());
  const { mirror } = explorer(snapshots);
  expect(readChildren(mirror, '/')).toEqual([{ path: '/src', name: 'src', kind: 'dir' }]);
  expect(mirror.filePaths()).toEqual(['/src/A', '/src/a']);
  expect(listings.mock.calls).toEqual([['metadata']]);
});

it('returns fresh direct children in stable directory-first order and leaves links unfollowed', () => {
  const { mirror } = explorer();
  const first = mirror.readdirSync('/src');
  expect(first.map((child) => child.name)).toEqual(['z', 'A', 'a', 'Link']);
  Object.assign(first[0]!, { name: 'poisoned' });
  const next = mirror.readdirSync('/src');
  expect(next).not.toBe(first);
  for (const [i, child] of next.entries()) expect(child).not.toBe(first[i]);
  expect(readChildren(mirror, '/src')).toEqual([
    { path: '/src/z', name: 'z', kind: 'dir' },
    { path: '/src/A', name: 'A', kind: 'file' },
    { path: '/src/a', name: 'a', kind: 'file' },
    { path: '/src/Link', name: 'Link', kind: 'link', target: 'z' },
  ]);
  expect(mirror.readdirSync('/src/z')).toEqual([]);
  for (const path of ['/missing', '/src/a', '/src/Link']) {
    expect(() => mirror.readdirSync(path)).toThrow(`ENOENT: no such project directory ${path}`);
  }
  expect(() => mirror.readdirSync('/src/../src')).toThrow(TypeError);
});

it('replaces warm listings before notifying, rejects stale frames and drops listings on dispose', () => {
  const { mirror, owner, snapshots, initial } = explorer();
  const names = (path: string) => readChildren(mirror, path).map((child) => child.name);
  expect(names('/')).toEqual(['src']);
  expect(names('/src')).toEqual(['z', 'A', 'a', 'Link']);
  const seen: { root: string[]; src: string[] }[] = [];
  mirror.subscribe?.(() => seen.push({ root: names('/'), src: names('/src') }));
  owner.writeFileSync('/project/src/new', new Uint8Array());
  const update = collectFileUpdate(owner, root, '/project/src/new');
  if (!update) throw new Error('Expected a single-file update');
  snapshots.update(update);
  owner.renameSync('/project/src/z', '/project/moved');
  owner.rmSync('/project/src/A', {});
  owner.mkdirSync('/project/src/A', {});
  snapshots.update(collectSnapshot(owner, root));
  snapshots.update(initial);
  expect(seen).toEqual([
    { root: ['src'], src: ['z', 'A', 'a', 'Link', 'new'] },
    { root: ['moved', 'src'], src: ['A', 'a', 'Link', 'new'] },
  ]);
  expect(mirror.readdirSync('/src')[0]?.isDirectory).toBe(true);
  expect(readChildren(mirror, '/src')).toContainEqual({
    path: '/src/Link',
    name: 'Link',
    kind: 'link',
    target: 'z',
  });

  mirror.dispose();
  owner.mkdirSync('/project/later', {});
  snapshots.update(collectSnapshot(owner, root));
  expect(seen).toHaveLength(2);
  expect(names('/')).toEqual([]);
  expect(() => mirror.readdirSync('/src')).toThrow(/ENOENT/);
});
