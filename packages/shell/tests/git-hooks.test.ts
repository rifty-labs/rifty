import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV = {
  HOME: '/home/user',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

async function repo(form = '') {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/repo/.husky/_', { recursive: true });
  fs.mkdirSync('/repo/sub', { recursive: true });
  const shell = new Shell({ cwd: '/repo', env: ENV, fileSystem: fs });
  await shell.run('git init');
  fs.mkdirSync('/repo/.git/hooks', { recursive: true });
  const hook = (path: string, mode: number, body = '') => {
    fs.writeFileSync(path, new TextEncoder().encode(`#!/bin/sh\n${body}\n`));
    fs.chmodSync(path, mode);
  };
  let n = 0;
  const commit = async () => {
    fs.writeFileSync('/repo/a.txt', new TextEncoder().encode(`${++n}\n`));
    await shell.run('git add -A');
    const { exitCode, stderr } = await shell.run(`git commit -m one ${form}`);
    return { exitCode, stderr };
  };
  return { fs, shell, hook, commit };
}
describe.each(['', '-a', '/repo/a.txt', '-o /repo/a.txt', '-i /repo/a.txt'])(
  'git commit %s',
  (form) => {
    it('runs an executable hook; one without the bit is ignored with a hint', async () => {
      const { shell, hook, commit } = await repo(form);
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      hook('/repo/.git/hooks/pre-commit', 0o644, 'exit 2');
      hook('/repo/.git/hooks/commit-msg.sample', 0o755, 'exit 2');
      expect(await commit()).toEqual({
        exitCode: 0,
        stderr: expect.stringContaining('not set as executable'),
      });
      // `chmod u-x`: the others' bits do not start it.
      hook('/repo/.git/hooks/pre-commit', 0o655, 'exit 2');
      expect(await commit()).toEqual({
        exitCode: 0,
        stderr: expect.stringContaining('not set as executable'),
      });
      await shell.run('git config advice.ignoredHook false');
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      hook('/repo/.git/hooks/pre-commit', 0o755, 'echo pre');
      hook('/repo/.git/hooks/commit-msg', 0o755, 'echo msg');
      expect(await commit()).toEqual({ exitCode: 0, stderr: 'pre\nmsg\n' });
    });

    it('core.hooksPath (husky) replaces .git/hooks and starts at the root of the worktree', async () => {
      const { shell, hook, commit } = await repo(form);
      hook('/repo/.git/hooks/pre-commit', 0o755, 'exit 2');
      await shell.run('git config core.hooksPath .husky/_');
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      hook('/repo/.husky/_/pre-commit', 0o755, 'echo "$0 $PWD"');
      await shell.run('cd sub');
      expect(await commit()).toEqual({ exitCode: 0, stderr: '.husky/_/pre-commit /repo\n' });
      await shell.run("git config core.hooksPath ''");
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    });

    it('an amended commit names post-rewrite, not the hooks it ran', async () => {
      const { shell, hook, commit } = await repo(form);
      await commit();
      hook('/repo/.git/hooks/pre-commit', 0o755, 'echo pre');
      hook('/repo/.git/hooks/post-rewrite', 0o755);
      expect(await commit()).toEqual({ exitCode: 0, stderr: 'pre\n' });
      expect((await shell.run(`git commit --amend -m two ${form}`)).stderr).toBe(
        'pre\nwarning: rifty does not run these git hooks: post-rewrite (.git/hooks)\n',
      );
    });

    it('that made no commit names none', async () => {
      const { shell, hook, commit } = await repo(form);
      await commit();
      for (const name of ['pre-commit', 'post-commit', 'post-index-change'])
        hook(`/repo/.git/hooks/${name}`, 0o755);
      const nothing = await shell.run(`git commit -m none ${form}`);
      expect([nothing.exitCode, nothing.stderr]).toEqual([1, '']);
    });
  },
);

// simple-git reads any stderr of a failed command as its error.
it.each(['git push nowhere main', 'git commit --signoff -m x'])(
  '%s, refused, names no hook',
  async (line) => {
    const { shell, hook, commit } = await repo();
    await commit();
    for (const name of ['pre-commit', 'post-commit', 'post-index-change', 'pre-push'])
      hook(`/repo/.git/hooks/${name}`, 0o755);
    const { exitCode, stderr } = await shell.run(line);
    expect(exitCode).toBe(128);
    expect(stderr).not.toContain('hooks');
  },
);
