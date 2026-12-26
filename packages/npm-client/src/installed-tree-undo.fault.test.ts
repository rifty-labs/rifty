import { VfsError } from '@riftydev/vfs';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { treeUndo } from './installed-tree-undo.ts';
import { preflightPackageInstallPaths } from './linker.ts';

it.each([0, 1])(
  'keeps dangling siblings with one readable listing after %i failed reads',
  async (failures) => {
    const { vfs: store, fsSync } = createMemoryFs();
    const disk = new LinkResolvingFsSync(fsSync);
    const vfs = new LinkResolvingVfs(store, disk);
    const dir = 'node_modules/@s';
    await vfs.mkdir(`/app/${dir}`, { recursive: true });
    disk.symlinkSync('gone', `/app/${dir}/linked`);
    const incoming = preflightPackageInstallPaths(
      ['@s/new', '@s/other', '@s/linked'].map((name) => ({
        name,
        version: '1.0.0',
        files: {},
        dependencies: {},
      })),
    );
    const host = {
      rename: async (from: string, to: string) => disk.renameSync(from, to),
      remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
    };
    const read = store.readdir.bind(store);
    let attempts = 0;
    store.readdir = async (path) => {
      if (path === `/app/${dir}` && attempts++ !== failures) throw new VfsError('EIO', path);
      return read(path);
    };
    const changes = await treeUndo(vfs, '/app', host, incoming);
    store.readdir = read;
    await changes.discard(`${dir}/linked`);
    for (const { relativePath } of incoming) await vfs.mkdir(`/app/${relativePath}`);
    await changes.undo();
    expect(disk.readlinkSync(`/app/${dir}/linked`)).toBe('gone');
    expect((await vfs.readdir(`/app/${dir}`)).map(({ name }) => name)).toEqual(['linked']);
  },
);
