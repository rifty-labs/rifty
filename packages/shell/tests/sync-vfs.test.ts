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
  await expect(fs.symlink('/other', '/alias/start')).rejects.toMatchObject({ code: 'EEXIST' });
  await fs.writeFile('/tools/main.js', 'ok');
  expect(await fs.readFileText('/alias/start')).toBe('ok');
});
