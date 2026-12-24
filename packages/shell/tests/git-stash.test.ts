import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

// Git 2.56's cmd_stash reserves status 1 for merge conflicts. The shell follows Git 2.43.
const version = execFileSync('git', ['--version'], { encoding: 'utf8' });
const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(version) ?? [];
const nativeRefusal = Number(major) > 2 || (major === '2' && Number(minor) >= 56) ? 128 : 1;

async function pair() {
  installMemoryFs();
  const home = mkdtempSync(join(tmpdir(), 'rifty-stash-cli-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(cwd);
  const disk = syncMirror();
  disk.mkdirSync('/r', {});
  const write = (path: string, text: string) => {
    disk.writeFileSync(`/r/${path}`, Buffer.from(text));
    writeFileSync(join(cwd, path), text);
  };
  const config = (text: string) => write('.git/config', text);
  const oracle = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
      env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    });
  const compare = async (expected: 0 | 1 | 128, ...args: string[]) => {
    const result = makeCtx({ cwd: '/r' });
    const status = await git(args, result.ctx);
    const native = oracle(...args);
    expect(native.status, args.join(' ')).toBe(expected === 1 ? nativeRefusal : expected);
    expect({ status, stderr: result.err() }, args.join(' ')).toEqual({
      status: expected,
      stderr: native.stderr,
    });
    if (args[0] === 'config') expect(result.out()).toBe(native.stdout);
    if (args[1] === 'pop' && native.stdout.includes('The stash entry is kept')) {
      expect(result.out()).toContain(native.stdout.trimEnd().split('\n').at(-1));
    }
    return result.out();
  };
  const run = (...args: string[]) => compare(0, ...args);
  const refuse = (code: 1 | 128, ...args: string[]) => compare(code, 'stash', ...args);
  await run('init', '-b', 'main');
  const seed = async () => {
    write('first', 'one');
    write('last', 'two');
    await run('add', '.');
    await run('commit', '-m', 'base');
  };
  return { write, config, run, compare, refuse, seed, disk, cwd, oracle };
}

it('stash refusals match Git for unborn HEAD and empty or out-of-range selectors', async () => {
  const { run, refuse, seed, write } = await pair();
  await refuse(1, 'push');
  await seed();
  expect(await run('stash', 'push')).toBe('No local changes to save\n');
  for (const op of ['pop', 'apply', 'drop']) {
    await refuse(1, op);
    await refuse(1, op, 'stash@{0}');
  }
  write('last', 'change');
  await run('stash', 'push', '-m', 'save');
  for (const op of ['pop', 'apply', 'drop']) await refuse(128, op, 'stash@{1}');
});

it.each(['apply', 'pop'])(
  '%s rejects an overwrite before changing any path or dropping the entry',
  async (op) => {
    const { write, run, refuse, seed, disk } = await pair();
    await seed();
    write('first', 'new');
    write('last', 'also new');
    await run('stash', 'push', '-m', 'save');
    write('last', 'local');
    const before = await run('stash', 'list');
    await refuse(1, op);
    expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
    expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('local');
    expect(await run('stash', 'list')).toBe(before);
  },
);

it('an untracked collision keeps all paths and the selected stash', async () => {
  const { write, run, refuse, seed, disk } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push', '-m', 'save');
  write('extra', 'local');
  const before = await run('stash', 'list');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra')).toString()).toBe('local');
  expect(await run('stash', 'list')).toBe(before);
});

it('conflicting staged changes are refused before restoring even a clean path', async () => {
  const { write, run, seed, disk, cwd, oracle } = await pair();
  await seed();
  write('first', 'new');
  write('last', 'also new');
  await run('stash', 'push', '-m', 'save');
  write('last', 'conflict');
  await run('add', 'last');
  const before = await run('stash', 'list');
  expect(oracle('stash', 'pop').status).toBe(1);
  expect(readFileSync(join(cwd, 'last'), 'utf8')).toContain('<<<<<<< Updated upstream');
  const index = disk.readFileBytesSync('/r/.git/index').slice();
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'pop'], result.ctx)).toBe(128);
  expect(result.err()).toContain('git.stash.conflict');
  expect(disk.readFileBytesSync('/r/.git/index')).toEqual(index);
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('conflict');
  expect(await run('stash', 'list')).toBe(before);
});

it('a directory in the way of an added file refuses the entire pop', async () => {
  const { write, run, refuse, seed, disk, cwd } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push', '-m', 'save');
  mkdirSync(join(cwd, 'extra'));
  disk.mkdirSync('/r/extra', {});
  write('extra/local', 'local');
  const before = await run('stash', 'list');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('one');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra/local')).toString()).toBe('local');
  expect(await run('stash', 'list')).toBe(before);
});

it('reports tracked and untracked collisions together', async () => {
  const { write, run, refuse, seed } = await pair();
  await seed();
  write('first', 'new');
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push');
  write('extra', 'local');
  write('first', 'local');
  await refuse(1, 'apply');
});

it('pop replaces an empty directory with the saved file', async () => {
  const { write, run, seed, disk, cwd } = await pair();
  await seed();
  write('extra', 'staged');
  await run('add', 'extra');
  await run('stash', 'push');
  mkdirSync(join(cwd, 'extra'));
  disk.mkdirSync('/r/extra', {});
  await run('stash', 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/extra')).toString()).toBe('staged');
});

it('unsupported options fail before consuming a stash or resetting an edit', async () => {
  const { write, run, seed, disk } = await pair();
  await seed();
  write('first', 'stash');
  await run('stash', 'push');
  write('last', 'local');
  const before = await run('stash', 'list');
  for (const args of [
    ['apply', '--index'],
    ['pop', '--index'],
    ['push', '--include-untracked'],
    ['push', 'last'],
  ]) {
    const result = makeCtx({ cwd: '/r' });
    expect(await git(['stash', ...args], result.ctx)).toBe(128);
    expect(result.err()).toContain('Not implemented: git.stash.');
  }
  expect(await run('stash', 'list')).toBe(before);
  expect(Buffer.from(disk.readFileBytesSync('/r/last')).toString()).toBe('local');
});

it.each([
  ['gone', '[!g]one'],
  ['gone', '[^g]one'],
  ['\u00e9', '?'],
  ['gone', 'GONE', 'core.ignoreCase', 'false'],
  ['gone', '*\n!GONE', 'core.ignoreCase', 'true'],
])('pop and apply keep %j: no rule in %j covers it for git', async (path, rule, ...set) => {
  const { write, refuse, run, seed, disk } = await pair();
  await seed();
  if (set.length) await run('config', ...set);
  write(path, 'stashed');
  await run('add', path);
  await run('stash', 'push');
  write('.gitignore', `${rule}\n`);
  write(path, 'mine');
  await refuse(1, 'apply');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync(`/r/${path}`)).toString()).toBe('mine');
});

it.each([
  // Goes above `ignorecase = true`: a bare `\\` at its end would join the two lines.
  ['core.hooksPath', '.husky\\', '*\n!GONE', 1],
  ['alias.co', '!f() {\n\tgit checkout "$@" # ; \n}; f', 'gone', 0],
  ['gui.title', ' 5" x', 'gone', 0],
  ['branch.ma"in.description', 'a\\"b ', 'gone', 0],
] as const)('git config %s %j reads back and leaves the rest readable', async (...row) => {
  const [key, value, rule, status] = row;
  const { write, config, compare, run, seed, disk, cwd } = await pair();
  await seed();
  config('[core]\n\thooksPath = x\n\tignorecase = true\n');
  await run('config', key, value);
  expect(await run('config', '--get', key)).toBe(`${value}\n`);
  const text = Buffer.from(disk.readFileBytesSync('/r/.git/config'));
  writeFileSync(join(cwd, '.git/config'), text);
  expect(await run('config', '--get', key)).toBe(`${value}\n`);
  write('gone', 'stashed');
  await run('add', 'gone');
  await run('stash', 'push');
  write('.gitignore', `${rule}\n`);
  write('gone', 'mine');
  await compare(status, 'stash', 'pop');
  const left = Buffer.from(disk.readFileBytesSync('/r/gone')).toString();
  expect(left).toBe(status === 0 ? 'stashed' : 'mine');
});

it('pop keeps the file and the entry when it cannot read core.ignorecase', async () => {
  const { write, run, seed, disk } = await pair();
  await seed();
  write('gone', 'stashed');
  await run('add', 'gone');
  await run('stash', 'push');
  const before = await run('stash', 'list');
  write('.gitignore', '*\n!GONE\n');
  write('gone', 'mine');
  await run('config', 'core.ignoreCase', '+1');
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'pop'], result.ctx)).toBe(128);
  expect(result.err()).toContain('Not implemented: git.config.core.ignorecase');
  expect(await run('stash', 'list')).toBe(before);
  expect(Buffer.from(disk.readFileBytesSync('/r/gone')).toString()).toBe('mine');
});

it.each([
  ['[core]\n\tignorecase\t= false\n', 'true', '*\n!GONE'],
  ['[core]\n\tignorecase\t= true\n', 'false', 'GONE'],
  ['[core] # mine\n\tignorecase = \\\n  true\n', 'false', 'GONE'],
  ['[core][user]\n\tname = Jo\n', 'true', '*\n!GONE'],
  ['[remote "o"]\n\turl = https://h.example/r\n[core] # mine\n[user]\n', 'true', '*\n!GONE'],
  [
    '[remote "o"]\n\turl = https://h.example/r\n[core] # mine\n\tignorecase = false\n',
    'true',
    '*\n!GONE',
  ],
  ['[remote "o"]\n\turl = https://h.example/r\n[user][core]\n[user]\n', 'true', '*\n!GONE'],
])('git config sets core.ignorecase in %j to %s, and pop keeps the file', async (...row) => {
  const [text, value, rule] = row;
  const { write, config, refuse, run, seed, disk } = await pair();
  await seed();
  write('gone', 'stashed');
  await run('add', 'gone');
  await run('stash', 'push');
  config(text);
  await run('config', 'core.ignorecase', value);
  // isomorphic-git would take a section it does not recognise for a part of the remote.
  if (text.includes('[remote')) await run('remote', 'remove', 'o');
  expect(await run('config', '--get', 'core.ignorecase')).toBe(`${value}\n`);
  write('.gitignore', `${rule}\n`);
  write('gone', 'mine');
  await refuse(1, 'apply');
  await refuse(1, 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/gone')).toString()).toBe('mine');
});

it('40 random configs after `git config`, `remote add` and `remote remove` hold what git holds', async () => {
  const { config, run, disk, cwd, oracle } = await pair();
  let state = 1;
  const below = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;
  const sections = [
    ...['[core]\n\tbare = false', '[core] # mine\n\tignorecase = false', '[Core]\n# c\n\tx1 = 1'],
    ...[
      '[user]\t; me\n\tname\t= Jo',
      '[user]\n\tname = "Jo # x"\n\n',
      '[branch  "main"]\n\trebase',
    ],
    ...['[remote "p"]\n\turl = https://p.example', '[remote "p"] # c\n\tfetch = +a:b'],
    ...['[alias] # c\n\tl1 = log \\\n\t\t-1 # c', '# [remote "o"]\n; c'],
  ];
  const remote = [
    '[remote "o"]\n\turl = https://o.example\n\tfetch = +refs/heads/*:refs/remotes/o/*',
    '[remote "o"] # c\n\turl\t= \\\n  https://o.example',
    '[remote  "o"]\n; c\n\turl = "https://o.example"\n\t# c',
  ];
  const keys = ['core.ignorecase', 'core.x1', 'user.name', 'remote.o.url', 'remote.p.proxy'];
  for (let i = 0; i < 40; i++) {
    const some = () => Array.from({ length: below(4) }, () => pick(sections));
    const text = [...some(), pick(remote), ...some()].join('\n') + pick(['', '\n']);
    const steps = [
      ...Array.from({ length: 1 + below(2) }, () => ['config', pick(keys), pick(['true', 'a #b'])]),
      ...pick([[], [['remote', 'add', 'n', 'https://n.example']]]),
      ['remote', 'remove', 'o'],
      ...pick([[], [['remote', 'add', 'o', 'https://new.example']]]),
    ];
    config(pick([text, text, text.replaceAll('\n', '\r\n')]));
    for (const step of steps) {
      // Of several values git replaces none.
      if (
        step[0] === 'config' &&
        oracle('config', '--get-all', step[1] ?? '').stdout.split('\n').length > 2
      )
        continue;
      await run(...step);
    }
    const theirs = oracle('config', '--local', '--null', '--list').stdout;
    writeFileSync(join(cwd, 'ours'), disk.readFileBytesSync('/r/.git/config'));
    const ours = oracle('config', '--file', 'ours', '--null', '--list').stdout;
    // `remote add` writes its two keys in the other order.
    const key = (entry: string) => entry.split('\n', 1).join();
    const byKey = (list: string) =>
      list.split('\0').sort((x, y) => (key(x) < key(y) ? -1 : Number(key(x) > key(y))));
    expect(byKey(ours), JSON.stringify({ text, steps })).toEqual(byKey(theirs));
  }
}, 60_000);

it.each([
  '[core] # mine\n\tbare = false\n',
  '[core] # mine\n\tautocrlf = false\n',
  '[user][core]\n',
])('git config sets what isomorphic-git reads by itself, in %j', async (text) => {
  const { write, config, run, seed } = await pair();
  await seed();
  config(text);
  await run('config', 'core.autocrlf', 'true');
  write('new', 'a\r\n');
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['add', 'new'], result.ctx), result.err()).toBe(0);
  const shown = makeCtx({ cwd: '/r' });
  await git(['show', ':new'], shown.ctx);
  expect(shown.out()).toBe('a\n');
});

it('git config does not bring other settings of a commented section into force', async () => {
  const { write, config, run, seed, disk } = await pair();
  await seed();
  config('[core] # mine\n\tautocrlf = true\n\tignorecase = true\n');
  await run('config', 'core.ignorecase', 'false');
  // isomorphic-git's `autocrlf` takes the CR out of a binary file too.
  write('first', 'x\0y\r\n');
  await run('stash', 'push');
  await run('stash', 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('x\0y\r\n');
});

it.each([
  '[user]\n\tname\t= Jo\n\temail = j@x\n',
  '[user] # me\n\tname = "Jo # \\"x\\" y"\n\temail = j@x\n',
  '[user]\n\tname = CORP\\\\jo\n\temail = j@x\n',
])('stash push takes its author from %j', async (text) => {
  const { write, config, seed, cwd } = await pair();
  await seed();
  config(text);
  write('first', 'new');
  const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' };
  const native = (...args: string[]) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  expect(native('stash', 'push').status).toBe(0);
  const show = ['log', '-n', '1', '--format=%an <%ae>', 'refs/stash'];
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'push'], result.ctx), result.err()).toBe(0);
  const shown = makeCtx({ cwd: '/r' });
  await git(show, shown.ctx);
  expect(shown.out()).toBe(native(...show).stdout);
});

it('a new branch with a quote in its name follows its remote branch', async () => {
  const { write, run, seed, disk, cwd } = await pair();
  await seed();
  await run('remote', 'add', 'origin', 'https://h.example/r');
  const refs = '.git/refs/remotes/origin';
  mkdirSync(join(cwd, refs), { recursive: true });
  disk.mkdirSync(`/r/${refs}`, { recursive: true });
  const main = Buffer.from(disk.readFileBytesSync('/r/.git/refs/heads/main'));
  disk.writeFileSync(`/r/${refs}/far`, main);
  writeFileSync(join(cwd, refs, 'far'), readFileSync(join(cwd, '.git/refs/heads/main')));
  await run('switch', '-c', 'a"b', 'origin/far');
  // Read by rifty and by git from the file each of them wrote, then by git from rifty's.
  expect(await run('config', 'branch.a"b.merge')).toBe('refs/heads/far\n');
  write('.git/config', Buffer.from(disk.readFileBytesSync('/r/.git/config')).toString());
  expect(await run('config', 'branch.a"b.remote')).toBe('origin\n');
});

it('a config git cannot read stops a command before it writes', async () => {
  const { write, config, run, seed, oracle } = await pair();
  await seed();
  write('first', 'new');
  await run('add', 'first');
  const log = await run('log', '--format=%s');
  const text = '[core]\n\tbare = false\n!! bad\n';
  config(text);
  const env = Object.fromEntries(
    ['AUTHOR', 'COMMITTER'].flatMap((who) => [
      [`GIT_${who}_NAME`, 'Jo'],
      [`GIT_${who}_EMAIL`, 'j@x'],
    ]),
  );
  for (const args of [
    ['commit', '-m', 'two'],
    ['stash', 'push'],
    ['add', '.'],
    ['switch', '-c', 'side'],
    ['config', 'user.name', 'Jo'],
  ]) {
    const result = makeCtx({ cwd: '/r', env });
    expect(await git(args, result.ctx), args.join(' ')).toBe(oracle(...args).status);
    expect(result.err(), args.join(' ')).toContain('git.config (!! bad)');
  }
  config('[core]\n\tbare = false\n');
  expect(await run('log', '--format=%s')).toBe(log);
  expect(await run('stash', 'list')).toBe('');
});
