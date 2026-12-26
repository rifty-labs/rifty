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
  const hook = (path: string, mode: number, body = '') => {
    fs.writeFileSync(path, new TextEncoder().encode(`#!/bin/sh\n${body}\n`));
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
  it('the executable bit decides; ignored hooks warn unless disabled', async () => {
    const { shell, hook, commit } = await repo();
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    hook('/repo/.git/hooks/pre-commit', 0o644, 'exit 2');
    hook('/repo/.git/hooks/commit-msg.sample', 0o755);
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
    const { shell, hook, commit } = await repo();
    hook('/repo/.git/hooks/pre-commit', 0o755, 'exit 2');
    await shell.run('git config core.hooksPath .husky/_');
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    hook('/repo/.husky/_/pre-commit', 0o755, 'echo "$0 $PWD"');
    await shell.run('cd sub');
    expect(await commit()).toEqual({ exitCode: 0, stderr: '.husky/_/pre-commit /repo\n' });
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
    for (const line of ['git commit --signoff -m x', 'git push nowhere main']) {
      const { exitCode, stderr } = await shell.run(line);
      expect(exitCode, line).toBe(128);
      expect(stderr, line).not.toContain('hooks');
    }
  });
});
