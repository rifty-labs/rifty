import { makeGit, vfsToGitFs } from '@riftydev/git';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createPlaygroundScmAdapter } from '../workbench/internal/playground-scm.ts';
import { resolveOwnerGitCommitIdentity } from './owner-git-commit-identity.ts';

const git = { getConfig: async (key: string) => (key === 'user.name' ? 'U' : undefined) };

it('a commit from the panel has the date of the environment, with its zone', async () => {
  const at = (date: string) => resolveOwnerGitCommitIdentity(git, { GIT_AUTHOR_DATE: date });
  expect(await at('1600000000 +0200')).toEqual({
    name: 'U',
    email: 'rifty@localhost',
    timestamp: 1_600_000_000,
    timezoneOffset: -120,
  });
  await expect(at('soon')).rejects.toThrow('invalid date format: soon');
});

it('a name no commit can hold refuses the commit, not the project', async () => {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir('/p');
  const g = makeGit({ fs: vfsToGitFs(fsSync), dir: '/p' });
  await g.init();
  const seed = { name: 'S', email: 's@e.com', timestamp: 1, timezoneOffset: 0 };
  await g.commit({ message: 'seed', author: seed, committer: seed });
  await g.setConfig('user.name', '');
  await vfs.writeFile('/p/a', '1');
  await g.add('a');
  const scm = await createPlaygroundScmAdapter({
    projectRoot: '/p',
    vfs,
    git: g,
    commitIdentity: () => resolveOwnerGitCommitIdentity(g, {}),
  });
  await expect(scm.commit('x')).rejects.toThrow('empty ident name');
  await g.setConfig('user.name', 'U');
  await scm.commit('x');
  expect((await g.log())[0]?.author.name).toBe('U');
});
