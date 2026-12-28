/** Stashes of rifty as the host's git lists, pops and drops them: both work in one repository. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, promises, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import git from 'isomorphic-git';
import { GitStashManager } from 'isomorphic-git/managers';
import { FileSystem } from 'isomorphic-git/models';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type GitFs, makeGit } from '../src/index.ts';

const LOG = '.git/logs/refs/stash';
const fs = { promises } as unknown as GitFs;

async function repo(name = 'T U', email = 't@example.com') {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-stash-log-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const native = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        HOME: dir,
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_DATE: process.env.GIT_AUTHOR_DATE,
        GIT_COMMITTER_DATE: process.env.GIT_COMMITTER_DATE,
      },
    });
    if (status !== 0) throw new Error(stderr);
    // git goes on after it, and may take another stash than the one asked for.
    expect(stderr).not.toContain('log for ref');
    return stdout.trimEnd();
  };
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
    for (const command of ['create', 'push', 'apply', 'pop', 'drop'] as const)
      it(`${command} with ${count}`, async () => {
        const { native, write, g, log, old, list, file } = await repo();
        let stack: string[] = [];
        for (let n = 1; n <= count; n++) {
          await old(`s${n}`);
          stack = [`s${n}`, ...stack];
        }
        expect(list()).toEqual([]);

        const before = log();
        const listed = stack.map((message, index) => ({ index, message: `On main: ${message}` }));
        expect(await g.stash('list')).toMatchObject(listed);
        expect(log()).toBe(before);

        if (command === 'push') {
          write('new');
          stack = ['new', ...stack];
        }
        await g.stash(command, command === 'push' ? 'new' : undefined);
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
  ['T', 't', '日本\u3000語\u00a0 \u2028x'],
])('the lines of `%s` <%s> with %j are those of git', async (name, email, message) => {
  const logs = await Promise.all(
    ['git', 'rifty'].map(async (by) => {
      const { native, write, g, log } = await repo(name, email);
      for (const text of ['x', 'y']) {
        write(text);
        if (by === 'git') native('stash', 'push', '-q', '-m', message);
        else await g.stash('push', message);
      }
      expect(await g.stash('list')).toMatchObject(
        native('stash', 'list', '--format=%H%x00%gn%x00%ge%x00%gs')
          .split('\n')
          .map((line, index) => {
            const [oid, name, email, message] = line.split('\0');
            return { index, oid, message, by: { name, email } };
          }),
      );
      const [first, second] = [native('rev-parse', 'stash@{1}'), native('rev-parse', 'stash@{0}')];
      return log()
        .replaceAll(first, 'FIRST')
        .replaceAll(second, 'SECOND')
        .replace(/> \d+ /g, '> TIME ');
    }),
  );
  expect(logs[1]).toBe(logs[0]);
});

describe('git pops the stash asked for', () => {
  for (const made of ['old', 'new'] as const)
    for (const [op, dropped] of [
      ['create', undefined],
      ...[0, 1, 2, 3].flatMap((index) => [['drop', index] as const, ['pop', index] as const]),
    ] as const)
      it(`${made} ones, after ${op} ${dropped ?? ''} in rifty`, async () => {
        const { native, write, g, old, list, file } = await repo();
        const stack = ['s4', 's3', 's2', 's1'];
        for (const message of stack.toReversed())
          if (made === 'old') await old(message);
          else {
            write(message);
            await g.stash('push', message);
          }
        await g.stash(op, undefined, dropped);
        if (dropped !== undefined) {
          native('checkout', '-q', '--', 'a');
          stack.splice(dropped, 1);
        }
        expect(list()).toEqual(rows(stack));
        expect(() => native('stash', 'show', `stash@{${stack.length}}`)).toThrow('only has');
        for (const index of [stack.length - 1, 1]) {
          native('stash', 'pop', `stash@{${index}}`);
          expect(file()).toBe(stack.splice(index, 1)[0]);
          native('checkout', '-q', '--', 'a');
          expect(list()).toEqual(rows(stack));
        }
      });
});

describe('after `git gc` on the host, which packs refs/stash', () => {
  for (const command of ['apply', 'pop', 'drop', 'clear'] as const)
    for (const count of [1, 2])
      it(`${command} of ${count}`, async () => {
        const { native, write, g, list, file } = await repo();
        let stack = ['s2', 's1'].slice(-count);
        for (const message of stack.toReversed()) {
          write(message);
          await g.stash('push', message);
        }
        native('gc', '-q');
        await g.stash(command);
        expect(file()).toBe(command === 'apply' || command === 'pop' ? stack[0] : 'base');
        if (command !== 'apply') stack = command === 'clear' ? [] : stack.slice(1);
        expect(list()).toEqual(rows(stack));
        expect(native('for-each-ref', 'refs/stash')).toBe(
          stack.length ? `${native('rev-parse', 'stash@{0}')} commit\trefs/stash` : '',
        );
      });
});

it.each(['', 'mine'])('off a branch the message %j is that of git', async (message) => {
  const { native, write, g, list } = await repo();
  native('checkout', '-q', '--detach');
  write('x');
  native('stash', 'push', '-q', '-m', message);
  write('longer');
  await g.stash('push', message);
  const [ours, theirs] = list().map((line) => line.replace(/^\S+ /, ''));
  expect(ours).toBe(theirs);
});

it('the same stash twice in one second is one entry, as in git', async () => {
  vi.setSystemTime(1_700_000_000_000);
  for (const name of ['GIT_AUTHOR_DATE', 'GIT_COMMITTER_DATE'])
    vi.stubEnv(name, '1700000000 +0000');
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
  const lists = await Promise.all(
    ['git', 'rifty'].map(async (by) => {
      const { native, write, g, list } = await repo();
      for (let n = 0; n < 2; n++) {
        write('x');
        if (by === 'git') native('stash', 'push', '-q', '-m', 'same');
        else await g.stash('push', 'same');
      }
      return list();
    }),
  );
  expect(lists[1]).toEqual(lists[0]);
  expect(lists[1]).toEqual(rows(['same']));
});

it('a log with SHA-256 names is listed and cleared; the other commands refuse and leave it alone', async () => {
  const { dir, native, write, log, list } = await repo();
  rmSync(join(dir, '.git'), { recursive: true });
  native('init', '-q', '-b', 'main', '--object-format=sha256');
  native('config', 'user.name', 'T');
  native('config', 'user.email', 't');
  native('add', 'a');
  native('commit', '-qm', 'two');
  for (const text of ['x', 'y']) {
    write(text);
    native('stash', 'push', '-q', '-m', text);
  }
  const before = log();
  const g = makeGit({ fs, dir });
  expect(await g.stash('list')).toHaveLength(2);
  for (const command of ['create', 'push', 'apply', 'pop', 'drop'] as const)
    await expect(g.stash(command)).rejects.toThrow('git.object-format.sha256');
  expect(log()).toBe(before);
  await g.stash('clear');
  expect([list(), native('for-each-ref', 'refs/stash')]).toEqual([[], '']);
});

it('a stash of isomorphic-git comes back after `git gc` too', async () => {
  const { dir, native, write, g, file } = await repo();
  write('saved');
  await git.stash({ fs, dir, op: 'push' });
  write('newer');
  await g.stash('push', 'newer');
  native('gc', '-q');
  await g.stash('apply', undefined, 1);
  expect(file()).toBe('saved');
  expect(native('rev-parse', 'refs/stash')).toBe(native('rev-parse', 'stash@{0}'));
  native('checkout', '-q', '--', 'a');
  await g.stash('drop');
  native('pack-refs', '--all');
  await g.stash('pop');
  expect([file(), await g.stash('list')]).toEqual(['saved', []]);
});

it('an old message in several lines is one entry again', async () => {
  const { g, old, list, native } = await repo();
  await old('two\r\n\nlines');
  await old('next');
  expect(await g.stash('list')).toHaveLength(2);
  await g.stash('create');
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
  await g.stash('create');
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
  await g.stash('create');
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
    for (const command of verb === 'readFile'
      ? (['push', 'list', 'drop'] as const)
      : (['push', 'drop'] as const))
      await expect(makeGit({ fs, dir }).stash(command)).rejects.toBe(error);
    expect([log(), native('rev-parse', 'refs/stash'), file()]).toEqual([before, tip, 'edit']);
  });
});

for (const count of [0, 2])
  it(`[fault: torn-state] tab closes between store's ref and log after ${count} entries`, async () => {
    const { dir, write, g, list, native } = await repo();
    for (let n = 0; n < count; n++) {
      write(`user${n}`);
      native('stash', 'push', '-m', `user${n}`);
    }
    const old = list();
    const before = await g.stash('list');
    write('work');
    const id = await g.stash('create');
    if (typeof id !== 'string') throw new Error('missing stash');
    // Snapshot at the second write, without unwinding the operation.
    const target = join(dir, LOG);
    const interrupted = makeGit({
      dir,
      fs: {
        promises: {
          ...promises,
          writeFile: async (path: string, bytes: Uint8Array) => {
            if (path === target) {
              expect(readFileSync(join(dir, '.git/refs/stash'), 'utf8').trim()).toBe(id);
              expect(list()).toEqual(old);
              expect(await g.stash('list')).toEqual(before);
            }
            await promises.writeFile(path, bytes);
          },
        },
      } as unknown as GitFs,
    });
    const first = count ? readFileSync(target) : undefined;
    await interrupted.stash('store', 'backup', id);
    if (first) writeFileSync(target, first);
    else rmSync(target);
    expect(list()).toEqual(old);
    expect(await g.stash('list')).toEqual(before);
    await g.stash('store', 'again', id);
    expect(list()).toEqual([
      'stash@{0}: again',
      ...old.map((s, i) => s.replace(`@{${i}}`, `@{${i + 1}}`)),
    ]);
    await g.stash('drop', undefined, 0);
    expect(await g.stash('list')).toEqual(before);
    expect(list()).toEqual(old);
  });

it('a number selects an old stash as `stash@{n}` does', async () => {
  const { g, old, file, native } = await repo();
  await old('s1');
  native('checkout', '-q', '--', 'a');
  await g.stash('apply', undefined, '0');
  expect(file()).toBe('s1');
});
