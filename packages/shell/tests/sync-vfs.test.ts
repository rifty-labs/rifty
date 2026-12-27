import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { syncVfs } from '../src/commands/_sync-vfs.ts';

it('the shell async adapter walks the injected namespace and keeps a relative link target', async () => {
  const store = new MemoryFsSync();
  const fs = syncVfs(store);
  await fs.mkdir('/tools/bin', { recursive: true });
  await fs.symlink('tools/bin', '/alias');
  await fs.symlink('../main.js', '/alias/start');
  expect(await fs.readlink('/alias/start')).toBe('../main.js');
  expect(store.readlinkSync('/tools/bin/start')).toBe('../main.js');
  await fs.symlink('beside', '/start');
  await fs.symlink('physical', '/alias/../start');
  expect(await fs.readlink('/alias/../start')).toBe('physical');
  expect(store.readlinkSync('/tools/start')).toBe('physical');
  expect(store.readlinkSync('/start')).toBe('beside');
  await expect(fs.symlink('/other', '/alias/start')).rejects.toMatchObject({ code: 'EEXIST' });
  await fs.writeFile('/tools/main.js', 'ok');
  expect(await fs.readFileText('/alias/start')).toBe('ok');
});

it('rejects relative link paths before the injected namespace walks ..', async () => {
  const fs = syncVfs(new MemoryFsSync());
  await fs.mkdir('/d');
  await fs.symlink('first', '/a');
  const both = await Promise.allSettled([fs.readlink('d/../a'), fs.symlink('second', 'd/../b')]);
  const refusal = {
    status: 'rejected',
    reason: expect.objectContaining({ message: expect.stringMatching(/absolute/) }),
  };
  expect(both).toEqual([refusal, refusal]);
  expect((await fs.readdir('/')).map(({ name }) => name)).toEqual(['a', 'd']);
});

it('refuses an empty or NUL target and takes no name', async () => {
  const fs = syncVfs(new MemoryFsSync());
  await expect(fs.symlink('', '/empty')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.symlink('a\0', '/nul')).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' });
  expect(await fs.readdir('/')).toEqual([]);
});
