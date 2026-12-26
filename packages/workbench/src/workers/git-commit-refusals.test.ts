/** What `git commit` refuses in a terminal, through the product's namespace and its guard. */
import { Shell } from '@riftydev/shell';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createGuestLayout } from './guest-layout.ts';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';

const OWNER = '/.rifty/workbench/v2/projects/p/tree';

async function terminal(...setup: string[]) {
  const store = new MemoryFsSync();
  store.mkdirSync(OWNER, { recursive: true });
  const ns = createProjectTerminalNamespace({
    layout: createGuestLayout('/home/project', OWNER),
    fileSystem: store,
    mutationGuard: async (_, apply) => await apply(),
  });
  const shell = new Shell({
    cwd: '/home/project',
    fileSystem: ns.fileSystem,
    mutationGuard: ns.mutationGuard,
    env: {
      HOME: '/home/user',
      GIT_AUTHOR_NAME: 'T',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 'T',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  });
  for (const line of ['git init -q', 'echo one >a', 'git add a', ...setup]) {
    const { exitCode, stderr } = await shell.run(line);
    expect(exitCode, `${line}: ${stderr}`).toBe(0);
  }
  return { shell, fs: ns.fileSystem };
}

it.each([
  ['-F nope', [], "fatal: could not read log file 'nope': No such file or directory\n"],
  ['--amend -m x', [], 'fatal: You have nothing to amend.\n'],
  ['-m x ../../outside', [], /^fatal: .*outside/],
  ['-m x', ['git config commit.cleanup strip'], 'Not implemented: git.commit.cleanup\n'],
])('commit %s keeps the code and the words of git', async (args, setup, said) => {
  const { shell } = await terminal(...setup);
  const { exitCode, stderr } = await shell.run(`git commit ${args}`);
  expect(stderr).toMatch(said);
  expect(exitCode).toBe(128);
});

it('a commit made by pre-commit is refused as git refuses it', async () => {
  const { shell, fs } = await terminal('git commit -qm base', 'echo two >a', 'git add a');
  fs.mkdirSync('/home/project/.git/hooks', { recursive: true });
  fs.writeFileSync(
    '/home/project/.git/hooks/pre-commit',
    new TextEncoder().encode(
      '#!/bin/sh\necho b >b; git add b; git commit -nqm inner; echo c >b; git add b\n',
    ),
    0o755,
  );
  const { exitCode, stderr } = await shell.run('git commit -m outer');
  expect(stderr).toMatch(/^fatal: cannot lock ref 'HEAD': is at [0-9a-f]{40} but expected /);
  expect(exitCode).toBe(128);
});
