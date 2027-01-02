/** `[include]` read through the library alone: no HOME, no PWD; what it costs a config without one. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { makeGit } from '../src/git.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

const VERSION = 'git version 2.53.0';
const LIVE = spawnSync('git', ['--version'], { encoding: 'utf8' }).stdout.trim() === VERSION;
/** What git 2.53 answered, where the host has another (CI: 2.56). */
const TAKEN: Record<string, { code: number; out: string; err: string }> = {
  tilde: {
    code: 128,
    out: '',
    err: "error: could not expand include path '~/h'\nfatal: bad config line 9 in file .git/config\n",
  },
  gitdir: { code: 0, out: 'own\n', err: '' },
};

/** `.git/config` after rifty's own lines, beside git 2.53 without HOME. */
async function both(name: string, config: string, files: Record<string, string> = {}) {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();
  const own = new TextDecoder().decode(await vfs.readFile('/r/.git/config'));
  const all = { ...files, '.git/config': own + config };
  for (const [path, text] of Object.entries(all)) await vfs.writeFile(`/r/${path}`, text);
  const rifty = await g.getConfig('a.v').then(
    (value) => ({ value }),
    (error: Error) => ({ error: error.message }),
  );
  if (!LIVE) return { git: TAKEN[name], rifty };
  const host = mkdtempSync(join(tmpdir(), 'rifty-include-'));
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: host };
  mkdirSync(join(host, '.git/objects'), { recursive: true });
  mkdirSync(join(host, '.git/refs'));
  writeFileSync(join(host, '.git/HEAD'), 'ref: refs/heads/main\n');
  for (const [path, text] of Object.entries(all)) writeFileSync(join(host, path), text);
  const git = spawnSync('git', ['config', 'a.v'], { cwd: host, env, encoding: 'utf8' });
  rmSync(host, { recursive: true });
  const answer = { code: git.status, out: git.stdout, err: git.stderr };
  expect(answer, `the record of ${name}`).toEqual(TAKEN[name]);
  return { git: answer, rifty };
}

it('without HOME `~/` in a path is a bad line, as in git', async () => {
  const { git, rifty } = await both('tilde', '[include]\n\tpath = ~/h\n[a]\n\tv = own\n');
  const line = /bad config line \d+ in file \.git\/config/.exec(git?.err ?? '')?.[0];
  expect(line).toBeDefined();
  expect(rifty).toEqual({ error: expect.stringContaining(line as string) });
});

it('without HOME `gitdir:~/` matches nothing, as in git', async () => {
  const config = '[includeIf "gitdir:~/"]\n\tpath = x\n[a]\n\tv = own\n';
  const { git, rifty } = await both('gitdir', config, { '.git/x': '[a]\n\tv = included\n' });
  expect(git).toEqual({ code: 0, out: 'own\n', err: '' });
  expect(rifty).toEqual({ value: 'own' });
});

/** Each call a read makes, by verb and path. */
function counted(fs: GitFs, calls: string[]): GitFs {
  const promises = { ...fs.promises };
  for (const [verb, call] of Object.entries(fs.promises)) {
    if (typeof call !== 'function') continue;
    Object.assign(promises, {
      [verb]: (...args: unknown[]) => {
        calls.push(`${verb} ${String(args[0])}`);
        return (call as (...a: unknown[]) => unknown).apply(fs.promises, args);
      },
    });
  }
  return { ...fs, promises };
}

it('a config without a directive costs what it did: its own file, nothing more', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  await makeGit({ fs: gitFsOf(vfs), dir: '/r' }).init();
  const calls: string[] = [];
  const g = makeGit({ fs: counted(gitFsOf(vfs), calls), dir: '/r', home: '/home', pwd: '/r' });
  expect(await g.getConfig('core.bare')).toBe('false');
  expect(calls).toEqual(['stat /r/.git', 'readFile /r/.git/config']);
});

it('HEAD is read for the first onbranch: alone, and once', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  await makeGit({ fs: gitFsOf(vfs), dir: '/r' }).init();
  const config = new TextDecoder().decode(await vfs.readFile('/r/.git/config'));
  await vfs.writeFile('/r/.git/x', '[a]\n\tv = x\n');
  const heads = async (directives: string) => {
    await vfs.writeFile('/r/.git/config', config + directives);
    const calls: string[] = [];
    const g = makeGit({ fs: counted(gitFsOf(vfs), calls), dir: '/r' });
    await g.getConfig('a.v');
    return calls.filter((call) => call.endsWith('/HEAD')).length;
  };
  expect(await heads('[includeIf "gitdir:**"]\n\tpath = x\n')).toBe(0);
  expect(
    await heads('[includeIf "onbranch:a"]\n\tpath = x\n[includeIf "onbranch:b"]\n\tpath = x\n'),
  ).toBe(1);
});

it('the second pass for remote urls runs at the first hasconfig: alone', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  await makeGit({ fs: gitFsOf(vfs), dir: '/r' }).init();
  const config = new TextDecoder().decode(await vfs.readFile('/r/.git/config'));
  await vfs.writeFile('/r/.git/y', '[remote "o"]\n\turl = /x\n');
  await vfs.writeFile('/r/.git/x', '[a]\n\tv = x\n');
  const reads = async (directives: string) => {
    await vfs.writeFile('/r/.git/config', config + directives);
    const calls: string[] = [];
    const g = makeGit({ fs: counted(gitFsOf(vfs), calls), dir: '/r' });
    const value = await g.getConfig('a.v');
    return [value, calls.filter((call) => /\/(config|x|y)$/.test(call)).length];
  };
  expect(await reads('[include]\n\tpath = y\n[includeIf "gitdir:**"]\n\tpath = x\n')).toEqual([
    'x',
    3,
  ]);
  const has = '[include]\n\tpath = y\n[includeIf "hasconfig:remote.*.url:/x"]\n\tpath = x\n';
  // Once: config, y; y and x twice to gather; x, y, x. Twice would be 13.
  expect(await reads(`${has}${has}`)).toEqual(['x', 9]);
});

it('an included file of the worktree is read as it is: no line ends of `core.autocrlf`, no index', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const calls: string[] = [];
  const g = makeGit({ fs: counted(gitFsOf(vfs), calls), dir: '/r' });
  await g.init();
  await g.setConfig('core.autocrlf', 'true');
  await g.setConfig('include.path', '../inc');
  await vfs.writeFile('/r/inc', '[a]\r\n\tv = inc\r\n');
  calls.length = 0;
  expect(await g.getConfig('a.v')).toBe('inc');
  expect((await g.listConfig('all'))?.at(-1)?.value).toBe('inc');
  expect(calls.filter((call) => /index|attributes/.test(call))).toEqual([]);
});
