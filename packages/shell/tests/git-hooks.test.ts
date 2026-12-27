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
const warned = (hooks: string, dir: string) => ({
  exitCode: 0,
  stderr: `warning: git hooks do not run in rifty: skipped ${hooks} (${dir})\n`,
});

// git gives the hooks of these an index of their own. TODO(backlog: shell/git-hooks-do-not-run)
describe.each(['-a', '/repo/a.txt', '-o /repo/a.txt', '-i /repo/a.txt'])(
  'git commit %s',
  (form) => {
    it('a commit names each hook git would have run; the executable bit decides, as in git', async () => {
      const { hook, commit } = await repo(form);
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      hook('/repo/.git/hooks/pre-commit', 0o644);
      hook('/repo/.git/hooks/commit-msg.sample', 0o755);
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      hook('/repo/.git/hooks/pre-commit', 0o755);
      hook('/repo/.git/hooks/commit-msg', 0o755);
      expect(await commit()).toEqual(warned('pre-commit, commit-msg', '.git/hooks'));
    });

    it('core.hooksPath (husky) replaces .git/hooks and starts at the root of the worktree', async () => {
      const { shell, hook, commit } = await repo(form);
      hook('/repo/.git/hooks/pre-commit', 0o755);
      await shell.run('git config core.hooksPath .husky/_');
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      hook('/repo/.husky/_/pre-commit', 0o755);
      await shell.run('cd sub');
      expect(await commit()).toEqual(warned('pre-commit', '.husky/_'));
    });

    it('an amended commit names post-rewrite too; an empty core.hooksPath runs none', async () => {
      const { shell, hook, commit } = await repo(form);
      await commit();
      hook('/repo/.git/hooks/post-rewrite', 0o755);
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      const amended = await shell.run(`git commit --amend -m two ${form}`);
      expect(amended.stderr).toBe(warned('post-rewrite', '.git/hooks').stderr);
      await shell.run("git config core.hooksPath ''");
      expect((await shell.run(`git commit --amend -m three ${form}`)).stderr).toBe('');
    });

    // simple-git reads any stderr of a failed command as its error; git leaves it empty here.
    it('what made no commit and sent nothing names none', async () => {
      const { shell, hook, commit } = await repo(form);
      expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
      for (const name of ['pre-commit', 'post-commit', 'pre-push'])
        hook(`/repo/.git/hooks/${name}`, 0o755);
      const nothing = await shell.run(`git commit -m none ${form}`);
      expect([nothing.exitCode, nothing.stderr]).toEqual([1, '']);
      for (const line of [`git commit --signoff -m x ${form}`, 'git push nowhere main']) {
        const { exitCode, stderr } = await shell.run(line);
        expect(exitCode, line).toBe(128);
        expect(stderr, line).not.toContain('hooks');
      }
    });

    it('runs none of them and leaves the message file alone; --no-verify names fewer', async () => {
      const { fs, shell, hook, commit } = await repo(form);
      await commit();
      for (const name of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'])
        hook(`/repo/.git/hooks/${name}`, 0o755, 'echo ran >>/repo/.git/ran');
      const message = '/repo/.git/COMMIT_EDITMSG';
      const all = 'pre-commit, prepare-commit-msg, commit-msg, post-commit';
      const some = 'prepare-commit-msg, post-commit';
      for (const text of [undefined, 'of another commit\n']) {
        if (text === undefined) fs.rmSync(message, { force: true });
        else fs.writeFileSync(message, new TextEncoder().encode(text));
        expect(await commit()).toEqual(warned(all, '.git/hooks'));
        for (const [args, names] of [
          [`-n ${form}`, some],
          [`--amend ${form}`, all],
          [`--amend -n ${form}`, some],
          ['--amend --only', all],
          ['--amend --only --no-verify', some],
        ]) {
          await shell.run(`echo ${args} >>a.txt`);
          const { exitCode, stderr } = await shell.run(`git commit -qm two ${args}`);
          expect({ exitCode, stderr }, args).toEqual(warned(names!, '.git/hooks'));
        }
        const refused = await shell.run(`git commit -qm '' --allow-empty ${form}`);
        expect(refused.exitCode, refused.stderr).toBe(1);
        const left = fs.existsSync(message)
          ? new TextDecoder().decode(fs.readFileBytesSync(message))
          : undefined;
        expect(left).toBe(text);
      }
      expect(fs.existsSync('/repo/.git/ran')).toBe(false);
    });
  },
);

describe('a plain git commit', () => {
  it('runs an executable hook; one without the bit is ignored with a hint', async () => {
    const { shell, hook, commit } = await repo();
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
    hook('/repo/.git/hooks/pre-commit', 0o644, 'exit 2');
    hook('/repo/.git/hooks/commit-msg.sample', 0o755, 'exit 2');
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
    await shell.run("git config core.hooksPath ''");
    expect(await commit()).toEqual({ exitCode: 0, stderr: '' });
  });

  it('an amended commit names post-rewrite, not the hooks it ran', async () => {
    const { shell, hook, commit } = await repo();
    await commit();
    hook('/repo/.git/hooks/pre-commit', 0o755, 'echo pre');
    hook('/repo/.git/hooks/post-rewrite', 0o755);
    expect(await commit()).toEqual({ exitCode: 0, stderr: 'pre\n' });
    expect((await shell.run('git commit --amend -m two')).stderr).toBe(
      'pre\nwarning: rifty does not run these git hooks: post-rewrite (.git/hooks)\n',
    );
  });

  it('that made no commit names none', async () => {
    const { shell, hook, commit } = await repo();
    await commit();
    for (const name of ['pre-commit', 'post-commit', 'post-index-change'])
      hook(`/repo/.git/hooks/${name}`, 0o755);
    const nothing = await shell.run('git commit -m none');
    expect([nothing.exitCode, nothing.stderr]).toEqual([1, '']);
  });
});
