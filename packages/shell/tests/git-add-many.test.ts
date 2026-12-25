import { makeGit, vfsToGitFs } from '@riftydev/git';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

it('`git add` and `git commit -a` of 100 files write the index once', async () => {
  installMemoryFs();
  const disk = syncMirror();
  const facade = makeGit({ fs: vfsToGitFs(disk), dir: '/r' });
  disk.mkdirSync('/r', { recursive: true });
  await facade.init();
  const who = { NAME: 'T', EMAIL: 't@example.com' };
  const env = Object.fromEntries(
    ['AUTHOR', 'COMMITTER'].flatMap((role) =>
      Object.entries(who).map(([key, value]) => [`GIT_${role}_${key}`, value]),
    ),
  );
  const writes = vi.spyOn(disk, 'writeFileSync');
  const run = async (text: string, ...args: string[]): Promise<number> => {
    for (let n = 0; n < 100; n++) disk.writeFileSync(`/r/${n}`, new TextEncoder().encode(text));
    writes.mockClear();
    const { ctx, err } = makeCtx({ cwd: '/r', env });
    expect(await git(args, ctx), err()).toBe(0);
    // `commit` writes it beside, and renames.
    const index = ['/r/.git/index', '/r/.git/index.rifty'];
    return writes.mock.calls.filter(([path]) => index.includes(String(path))).length;
  };
  expect(await run('one', 'add', '.')).toBe(1);
  expect(await run('three', 'add', '-A')).toBe(1);
  const names = Array.from({ length: 100 }, (_, n) => `${n}`);
  // The changed ones, and then all that are named.
  expect(await run('seven', 'add', '-f', ...names)).toBe(2);
  expect(await run('fours', 'commit', '-am', 'x')).toBe(1);
  expect(await facade.status()).toHaveLength(100);
  expect(new Set((await facade.status()).map((e) => e.kind === 'supported' && e.status))).toEqual(
    new Set(['111']),
  );
});
