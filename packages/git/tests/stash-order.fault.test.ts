import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { makeGit, vfsToGitFs } from '../src/index.ts';

it('[fault: torn-state] a failed first worktree reset leaves a published, recoverable stash', async () => {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r', {});
  const fs = vfsToGitFs(disk);
  const g = makeGit({ fs, dir: '/r' });
  await g.init();
  await g.setConfig('user.name', 'T');
  await g.setConfig('user.email', 't@example.com');
  disk.writeFileSync('/r/tool', Buffer.from('base'), 0o755);
  await g.add('tool');
  await g.commit({
    author: { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 },
    message: 'seed',
  });
  disk.writeFileSync('/r/tool', Buffer.from('only copy'));
  const error = new VfsError('EIO', '/r/tool', 'reset failed');
  const write = fs.promises.writeFile;
  const trap = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, data, opts) => {
    if (path === error.path) {
      const reader = makeGit({ fs, dir: '/r' });
      const published = await reader.resolveRef('refs/stash');
      expect(await reader.show(`${published}:tool`)).toMatchObject({
        type: 'blob',
        content: new TextEncoder().encode('only copy'),
      });
      throw error;
    }
    await write(path, data, opts);
  });
  await expect(g.stash('push', 'rescue')).rejects.toBe(error);
  trap.mockRestore();
  expect(Buffer.from(disk.readFileBytesSync('/r/tool')).toString()).toBe('only copy');
  const saved = await g.resolveRef('refs/stash');
  expect(await g.stash('list')).toHaveLength(1);
  expect(await g.show(`${saved}:tool`)).toMatchObject({
    type: 'blob',
    content: new TextEncoder().encode('only copy'),
  });
  disk.writeFileSync('/r/tool', Buffer.from('base'));
  await g.stash('pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/tool')).toString()).toBe('only copy');
  expect(disk.lstatSync('/r/tool').mode).toBe(0o755);
});
