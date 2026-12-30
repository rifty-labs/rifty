import { makeGit, vfsToGitFs } from '@riftydev/git';
import { Shell } from '@riftydev/shell';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createPlaygroundScmAdapter } from '../workbench/internal/playground-scm.ts';
import { GUEST_HOME, createGuestLayout } from './guest-layout.ts';
import { ownerGitFs, resolveOwnerGitCommitIdentity } from './owner-git-commit-identity.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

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

it('a panel already open sees later terminal config writes only in its own project', async () => {
  const { vfs, fsSync } = createMemoryFs();
  const open = async (name: string) => {
    const dir = `/projects/${name}/tree`;
    await vfs.mkdir(dir, { recursive: true });
    const git = makeGit({ fs: ownerGitFs(fsSync, dir), dir });
    await git.init();
    const seed = { name: 'starter', email: 's@example.invalid', timestamp: 1, timezoneOffset: 0 };
    await git.commit({ message: 'seed', author: seed, committer: seed });
    const scm = await createPlaygroundScmAdapter({
      projectRoot: dir,
      vfs,
      git,
      commitIdentity: (who) => resolveOwnerGitCommitIdentity(git, {}, who),
    });
    const cwd = '/home/project';
    const shell = new Shell({
      cwd,
      env: { HOME: GUEST_HOME },
      fileSystem: new ProjectTerminalFsSync(fsSync, createGuestLayout(cwd, dir)),
    });
    return { git, scm, shell };
  };
  const a = await open('a');
  const b = await open('b');
  const set = await a.shell.run(
    'git config --global user.name Ada && git config --global user.email ada@example.invalid && echo one >file && git add file && git commit -qm terminal',
  );
  expect(set.exitCode, set.stderr).toBe(0);
  expect((await b.shell.run('git config --global user.name')).exitCode).toBe(1);
  expect(await b.git.getConfig('user.name')).toBeUndefined();
  const staged = await a.shell.run('echo two >file && git add file');
  expect(staged.exitCode, staged.stderr).toBe(0);
  await a.shell.run('git config --global commit.gpgsign true');
  const before = await a.shell.run('git rev-parse HEAD && git show :file');
  await expect(a.scm.commit('unsigned')).rejects.toThrow(
    /git config commit.gpgsign false.*git commit --no-gpg-sign/,
  );
  expect(await a.shell.run('git rev-parse HEAD && git show :file')).toEqual(before);
  await a.shell.run('git config commit.gpgsign false && git config --global author.name Writer');
  await a.shell.run('git config --global committer.email bot@example.invalid');
  await a.scm.commit('panel');
  const log = await a.shell.run('git log -3 --format=%s/%an/%ae/%cn/%ce');
  expect(log.stdout).toBe(
    [
      'panel/Writer/ada@example.invalid/Ada/bot@example.invalid',
      'terminal/Ada/ada@example.invalid/Ada/ada@example.invalid',
      'seed/starter/s@example.invalid/starter/s@example.invalid\n',
    ].join('\n'),
  );
  await a.shell.run('echo "[bad" > ~/.gitconfig');
  await expect(a.scm.commit('broken')).rejects.toThrow(
    `bad config line 1 in file ${GUEST_HOME}/.gitconfig`,
  );
});
