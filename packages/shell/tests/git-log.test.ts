/** `git log` after a merge, beside the host's git: every commit of one second. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

async function merged() {
  installMemoryFs();
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-log-'));
  onTestFinished(() => rmSync(cwd, { recursive: true }));
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const env = (date: string) => ({
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com',
    GIT_COMMITTER_DATE: date,
  });
  const oracle = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...env('1700000000 +0000'),
        ...{ PATH: process.env.PATH, HOME: cwd, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
      },
    });
    return { status, stdout, stderr };
  };
  const rifty = async (...args: string[]) => {
    const { ctx, out, err } = makeCtx({ cwd: '/r', env: env('1700000000') });
    return { status: await git(args, ctx), stdout: out(), stderr: err() };
  };
  const both = async (...args: string[]) => {
    expect(oracle(...args), args.join(' ')).toMatchObject({ status: 0 });
    expect(await rifty(...args), args.join(' ')).toMatchObject({ status: 0 });
  };
  const commit = async (name: string, content: string) => {
    writeFileSync(join(cwd, name), content);
    disk.writeFileSync(`/r/${name}`, new TextEncoder().encode(content));
    await both('add', '-A');
    await both('commit', '-m', `${name} ${content}`);
  };
  await both('init', '-b', 'main');
  await commit('a', '1');
  await commit('b', '1');
  await both('checkout', '-b', 'side');
  await commit('a', '2');
  await both('checkout', 'main');
  await commit('b', '2');
  await both('checkout', '-b', 'topic');
  await both('merge', 'side');
  await both('rm', 'a');
  await both('commit', '-m', 'a goes');
  return { oracle, rifty };
}

it.each([
  [[]],
  [['-n', '3']],
  [['HEAD~1']],
  [['side..topic']],
  [['topic..side']],
  [['HEAD~2..']],
  [['--', 'a']],
  [['-n', '1', '--', 'a']],
  [['side..HEAD', '--', 'b']],
  [['--', '.']],
  [['--', 'never']],
])('git log %j: as git', async (args) => {
  const { oracle, rifty } = await merged();
  expect(await rifty('log', '--format=%s', ...args)).toEqual(oracle('log', '--format=%s', ...args));
});

it('git log -- <glob> is refused by name', async () => {
  const { rifty } = await merged();
  expect(await rifty('log', '--', '*.ts')).toMatchObject({
    status: 128,
    stdout: '',
    stderr: expect.stringContaining('git.log.glob-pathspec'),
  });
});
