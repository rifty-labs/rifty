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

async function repo() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/repo/.husky/_', { recursive: true });
  fs.mkdirSync('/repo/sub', { recursive: true });
  const shell = new Shell({ cwd: '/repo', env: ENV, fileSystem: fs });
  await shell.run('git init');
  fs.mkdirSync('/repo/.git/hooks', { recursive: true });
  const hook = (path: string, mode: number) => {
    fs.writeFileSync(path, new TextEncoder().encode('#!/bin/sh\n'));
    fs.chmodSync(path, mode);
  };
  let n = 0;
  const commit = async () => {
    fs.writeFileSync('/repo/a.txt', new TextEncoder().encode(`${++n}\n`));
    await shell.run('git add -A');
    const { exitCode, stderr } = await shell.run('git commit -m one');
    return { exitCode, stderr };
  };
  return { fs, shell, hook, commit };
}
const warned = (hooks: string, dir: string) => ({
  exitCode: 0,
  stderr: `warning: git hooks do not run in rifty: skipped ${hooks} (${dir})\n`,
});

describe('git hooks', () => {
  it('a commit names each hook git would have run; the executable bit decides, as in git', async () => {
    const { hook, commit } = await repo();
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    hook('/repo/.git/hooks/pre-commit', 0o644);
    hook('/repo/.git/hooks/commit-msg.sample', 0o755);
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    hook('/repo/.git/hooks/pre-commit', 0o755);
    hook('/repo/.git/hooks/commit-msg', 0o755);
    expect(await commit()).toEqual(warned('pre-commit, commit-msg', '.git/hooks'));
  });

  it('core.hooksPath (husky) replaces .git/hooks and starts at the root of the worktree', async () => {
    const { shell, hook, commit } = await repo();
    hook('/repo/.git/hooks/pre-commit', 0o755);
    await shell.run('git config core.hooksPath .husky/_');
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    hook('/repo/.husky/_/pre-commit', 0o755);
    await shell.run('cd sub');
    expect(await commit()).toEqual(warned('pre-commit', '.husky/_'));
  });

  it('an amended commit names post-rewrite too; an empty core.hooksPath runs none', async () => {
    const { shell, hook, commit } = await repo();
    await commit();
    hook('/repo/.git/hooks/post-rewrite', 0o755);
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    const amended = await shell.run('git commit --amend -m two');
    expect(amended.stderr).toBe(warned('post-rewrite', '.git/hooks').stderr);
    await shell.run("git config core.hooksPath ''");
    expect((await shell.run('git commit --amend -m three')).stderr).toBe('');
  });

  // simple-git reads any stderr of a failed command as its error; git leaves it empty here.
  it('what made no commit and sent nothing names none', async () => {
    const { shell, hook, commit } = await repo();
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    for (const name of ['pre-commit', 'post-commit', 'pre-push'])
      hook(`/repo/.git/hooks/${name}`, 0o755);
    const nothing = await shell.run('git commit -m none');
    expect([nothing.exitCode, nothing.stderr]).toEqual([1, '']);
    for (const line of ['git commit --no-verify -m x', 'git push nowhere main']) {
      const { exitCode, stderr } = await shell.run(line);
      expect(exitCode, line).toBe(128);
      expect(stderr, line).not.toContain('hooks');
    }
  });
});
