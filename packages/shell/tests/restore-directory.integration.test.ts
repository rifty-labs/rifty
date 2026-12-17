import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { expect, it, onTestFinished } from 'vitest';
import { Shell } from '../src/index.ts';

async function stagedDirectory(child: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-restore-leaf-'));
  installMemoryFs();
  onTestFinished(() => {
    resetSyncMirror();
    rmSync(cwd, { recursive: true, force: true });
  });
  const env = {
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const native = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...env, PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' },
    });
  const fs = syncMirror();
  fs.mkdirSync('/r', { recursive: true });
  const client = makeGit({ dir: '/r', fs: vfsToGitFs(fs) });
  const plans: string[][] = [];
  const shell = new Shell({
    cwd: '/r',
    env,
    mutationGuard: async (_, apply) =>
      apply(async (paths) => {
        plans.push([...paths]);
      }),
  });
  const both = async (cmd: string) => {
    native(...cmd.split(' '));
    const res = await shell.run(`git ${cmd}`);
    expect(res.exitCode, `${cmd} ${res.stderr}`).toBe(0);
  };
  const write = (name: string, text: string) => {
    writeFileSync(join(cwd, name), text);
    fs.writeFileSync(`/r/${name}`, Buffer.from(text));
  };
  await both('init -b main');
  write('entry', 'base');
  await both('add entry');
  await both('commit -m base');
  unlinkSync(join(cwd, 'entry'));
  fs.rmSync('/r/entry', {});
  const parent = child.slice(0, child.lastIndexOf('/'));
  mkdirSync(join(cwd, parent), { recursive: true });
  fs.mkdirSync(`/r/${parent}`, { recursive: true });
  write(child, 'staged');
  await both('add -A');
  write(child, 'edited');
  expect(await client.listFiles()).toEqual([child]);
  return { cwd, fs, shell, client, plans, native, both, write };
}

it.each(['entry/new', 'entry/nested/new'])(
  'restores a file over the staged directory containing %s like Git',
  async (child) => {
    const { cwd, fs, shell, client, plans, native, both } = await stagedDirectory(child);
    await both('restore -S -W -- entry');
    expect(await client.listFiles()).toEqual(native('ls-files').trim().split('\n'));
    expect((await shell.run('git show :entry')).stdout).toBe(native('show', ':entry'));
    expect(Buffer.from(fs.readFileBytesSync('/r/entry')).toString()).toBe(
      readFileSync(join(cwd, 'entry'), 'utf8'),
    );
    expect(plans).toEqual([
      child.split('/').map((_, index, parts) => `/r/${parts.slice(0, index + 1).join('/')}`),
    ]);
  },
);

it('refuses untracked obstructions before deleting any staged child or changing the index', async () => {
  const { fs, shell, write } = await stagedDirectory('entry/nested/new');
  write('entry/untracked', 'keep');
  const index = fs.readFileBytesSync('/r/.git/index').slice();
  const result = await shell.run('git restore -S -W -- entry');
  expect(result.exitCode).not.toBe(0);
  expect(fs.readFileBytesSync('/r/.git/index')).toEqual(index);
  expect(Buffer.from(fs.readFileBytesSync('/r/entry/nested/new')).toString()).toBe('edited');
  expect(Buffer.from(fs.readFileBytesSync('/r/entry/untracked')).toString()).toBe('keep');
  expect(result.stderr).toContain('entry/untracked');
});

it('keeps staged descendants when the blob replacing them cannot be read', async () => {
  const { fs, shell, client } = await stagedDirectory('entry/new');
  const oid = await client.hashBlob('base');
  fs.rmSync(`/r/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, {});
  const index = fs.readFileBytesSync('/r/.git/index').slice();
  const result = await shell.run('git restore -S -W -- entry');
  expect(result.exitCode).not.toBe(0);
  expect(fs.readFileBytesSync('/r/.git/index')).toEqual(index);
  expect(Buffer.from(fs.readFileBytesSync('/r/entry/new')).toString()).toBe('edited');
});
