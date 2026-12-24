/** Stashes of rifty as the host's git lists, pops and drops them: both work in one repository. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, promises, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitStashManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type GitFs, makeGit } from '../src/index.ts';

const LOG = '.git/logs/refs/stash';
const fs = { promises } as unknown as GitFs;

async function repo(name = 'T U', email = 't@example.com') {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-stash-log-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const native = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      stdio: 'pipe',
      encoding: 'utf8',
      env: { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    }).trimEnd();
  const write = (text: string) => writeFileSync(join(dir, 'a'), text);
  native('init', '-q', '-b', 'main');
  native('config', 'user.name', name);
  native('config', 'user.email', email);
  write('base');
  native('add', 'a');
  native('commit', '-qm', 'one');
  const g = makeGit({ fs, dir });
  const log = () => readFileSync(join(dir, LOG), 'utf8');
  /** A stash with the line rifty wrote before: isomorphic-git's writer is still there. */
  const old = async (message: string) => {
    write(message);
    const before = await promises.readFile(join(dir, LOG), 'utf8').catch(() => '');
    await g.stash('push', message);
    writeFileSync(join(dir, LOG), before);
    const manager = new GitStashManager({ fs: new FileSystem(fs), dir, gitdir: join(dir, '.git') });
    const stashCommit = native('rev-parse', 'refs/stash');
    await manager.writeStashReflogEntry({ stashCommit, message: `On main: ${message}` });
  };
  const list = () => native('stash', 'list').split('\n').filter(Boolean);
  const file = () => readFileSync(join(dir, 'a'), 'utf8');
  return { dir, native, write, g, log, old, list, file };
}

const rows = (stack: readonly string[]) =>
  stack.map((message, index) => `stash@{${index}}: On main: ${message}`);

describe('git after one command of rifty in a repository with old stashes', () => {
  for (const count of [1, 2, 3])
    for (const command of ['list', 'push', 'apply', 'pop', 'drop'] as const)
      it(`${command} with ${count}`, async () => {
        const { native, write, g, old, list, file } = await repo();
        let stack: string[] = [];
        for (let n = 1; n <= count; n++) {
          await old(`s${n}`);
          stack = [`s${n}`, ...stack];
        }
        expect(list()).toEqual([]);

        if (command === 'push') {
          write('new');
          stack = ['new', ...stack];
        }
        const answer = await g.stash(command, command === 'push' ? 'new' : undefined);
        if (command === 'list')
          expect(answer).toEqual(
            stack.map((message, index) => ({ index, message: `On main: ${message}` })),
          );
        if (command === 'apply' || command === 'pop') {
          expect(file()).toBe(stack[0]);
          native('checkout', '-q', '--', 'a');
        }
        if (command === 'pop' || command === 'drop') stack.shift();
        expect(list()).toEqual(rows(stack));

        if (stack.length > 1) {
          native('stash', 'drop', 'stash@{1}');
          stack.splice(1, 1);
          expect(list()).toEqual(rows(stack));
        }
        while (stack.length > 0) {
          native('stash', 'pop');
          expect(file()).toBe(stack.shift());
          native('checkout', '-q', '--', 'a');
          expect(list()).toEqual(rows(stack));
        }
        expect(await g.stash('list')).toEqual([]);
      });
});

it.each([
  ['T U', 't@example.com', 'plain'],
  ['T <x> U', 't<x>@y', ' two\n\n\tlines \n'],
  ['T', 't', 'a\r\nb  c\td'],
])('the lines of `%s` <%s> with %j are those of git', async (name, email, message) => {
  const logs = await Promise.all(
    ['git', 'rifty'].map(async (by) => {
      const { native, write, g, log } = await repo(name, email);
      for (const text of ['x', 'y']) {
        write(text);
        if (by === 'git') native('stash', 'push', '-q', '-m', message);
        else await g.stash('push', message);
      }
      const [first, second] = [native('rev-parse', 'stash@{1}'), native('rev-parse', 'stash@{0}')];
      return log()
        .replaceAll(first, 'FIRST')
        .replaceAll(second, 'SECOND')
        .replace(/> \d+ /g, '> TIME ');
    }),
  );
  expect(logs[1]).toBe(logs[0]);
});

it('an old message in several lines is one entry again', async () => {
  const { g, old, list, native } = await repo();
  await old('two\n\nlines');
  await old('next');
  expect(await g.stash('list')).toHaveLength(2);
  expect(list()).toEqual(rows(['next', 'two lines']));
  native('stash', 'drop');
  expect(list()).toEqual(rows(['two lines']));
});

it('an entry has the time and the zone of its commit', async () => {
  vi.stubEnv('TZ', 'Asia/Kolkata');
  onTestFinished(() => void vi.unstubAllEnvs());
  const { native, write, g } = await repo();
  write('x');
  await g.stash('push');
  const at = native('log', '-1', '--format=%cd', '--date=raw', 'stash');
  expect(at).toMatch(/ \+0530$/);
  expect(native('stash', 'list', '--date=raw', '--format=%gd')).toBe(`stash@{${at}}`);
});

it('an old line without an address is listed too', async () => {
  const { g, old, list } = await repo('T', '');
  await old('s1');
  await g.stash('list');
  expect(list()).toEqual(rows(['s1']));
});

it('no log is made where there was none', async () => {
  const { dir, g } = await repo();
  expect(await g.stash('list')).toEqual([]);
  await expect(promises.stat(join(dir, LOG))).rejects.toMatchObject({ code: 'ENOENT' });
});

it("git's own lines stay as they are", async () => {
  const { native, write, g, log } = await repo('T', 'a b');
  write('x');
  native('stash', 'push', '-q', '-m', 'mine <a> 1 +0000');
  const before = log();
  await g.stash('list');
  expect(log()).toBe(before);
});

describe('[fault: EIO] the log', () => {
  const broken = (verb: 'readFile' | 'writeFile') => {
    const error = Object.assign(new Error('EIO'), { code: 'EIO' });
    const failing = async (path: string, ...rest: unknown[]) => {
      if (path.endsWith(LOG)) throw error;
      return (promises[verb] as (...args: unknown[]) => Promise<unknown>)(path, ...rest);
    };
    return { error, fs: { promises: { ...promises, [verb]: failing } } as unknown as GitFs };
  };
  it.each(['readFile', 'writeFile'] as const)('%s fails: nothing has changed', async (verb) => {
    const { dir, write, old, log, file, native } = await repo();
    await old('s1');
    write('edit');
    const [before, tip] = [log(), native('rev-parse', 'refs/stash')];
    const { error, fs } = broken(verb);
    for (const command of ['push', 'list', 'drop'] as const)
      await expect(makeGit({ fs, dir }).stash(command)).rejects.toBe(error);
    expect([log(), native('rev-parse', 'refs/stash'), file()]).toEqual([before, tip, 'edit']);
  });
});
