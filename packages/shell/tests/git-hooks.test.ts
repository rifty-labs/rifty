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
  return { shell, hook, commit };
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

  it('a push names pre-push', async () => {
    const { shell, hook, commit } = await repo();
    hook('/repo/.git/hooks/pre-push', 0o755);
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    const pushed = await shell.run('git push nowhere main');
    expect(pushed.stderr).toContain('skipped pre-push (.git/hooks)');
  });
});
