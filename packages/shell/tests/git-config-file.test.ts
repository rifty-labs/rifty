/** What rifty's commands write to `.git/config`, read back by the host's git. */
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

type Pair = Awaited<ReturnType<typeof pair>>;

function sameSettings({ disk, cwd, oracle }: Pair, label: string): void {
  writeFileSync(join(cwd, 'ours'), disk.readFileBytesSync('/r/.git/config'));
  const ours = oracle('config', '--file', 'ours', '--null', '--list').stdout;
  const theirs = oracle('config', '--local', '--null', '--list').stdout;
  expect(ours.split('\0'), label).toEqual(theirs.split('\0'));
}

function random(seed: number) {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) % n;
  };
  return { below, pick: <T>(from: readonly T[]): T => from[below(from.length)] as T };
}

it('40 random configs after `git config`, `remote add` and `remote remove` hold what git holds', async () => {
  const repo = await pair();
  const { config, run, oracle } = repo;
  const { below, pick } = random(1);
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
  const urls = ['https://n.example', 'https://n.example/a b"c;d#e', 'C:\\r\\', ' x '];
  const names = ['n', 'a"b', 'fix#1', 'a/b', 'A.b', 'é', "it's", 'a]b'];
  for (let i = 0; i < 40; i++) {
    const some = () => Array.from({ length: below(4) }, () => pick(sections));
    const text = [...some(), pick(remote), ...some()].join('\n') + pick(['', '\n']);
    const name = pick(names);
    const steps = [
      ...Array.from({ length: 1 + below(2) }, () => ['config', pick(keys), pick(['true', 'a #b'])]),
      ...pick([[], [['remote', 'add', name, pick(urls)]]]),
      ['remote', '-v'],
      ['remote', 'remove', 'o'],
      ...pick([[], [['remote', 'add', 'o', pick(urls)]]]),
      ['remote'],
    ];
    config(pick([text, text, text.replaceAll('\n', '\r\n')]));
    const label = JSON.stringify({ text, steps });
    for (const step of steps) {
      // Of several values git replaces none, and it lists each url of a remote; rifty the last.
      const key = step[0] === 'config' ? step[1] : step[1] === '-v' ? 'remote.p.url' : undefined;
      if (key && oracle('config', '--get-all', key).stdout.split('\n').length > 2) continue;
      try {
        await run(...step);
      } catch (error) {
        throw new Error(label, { cause: error });
      }
    }
    sameSettings(repo, label);
  }
}, 60_000);

const O = '[remote "o"]\n\turl = u\n';
it.each([
  ['a key under a commented header', `${O}[core] # c\n\tbare = false\n`, 'core.x', '1'],
  ['a key set under one already', `${O}[core] # c\n\tx = 0\n\tautocrlf = true\n`, 'core.x', '1'],
  ['a tab before =', `${O}[core]\n\tx\t= 0\n`, 'core.x', '1'],
  ['two headers on a line', `${O}[core][user]\n\tname = Jo\n`, 'core.x', '1'],
  ['the other one of two', `${O}[user][core]\n[user]\n`, 'core.x', '1'],
  ['a setting beside its header', `${O}[core] x = 0\n\tautocrlf = true\n`, 'core.x', '1'],
  ['no value, CRLF', `${O}[merge] # c\r\n\tff\r\n\tx\r\n`, 'merge.x', '1'],
  [
    'keys where the later one counts',
    `${O}[core] # c\n\tcommentChar = !\n\tcommentString = %\n`,
    'core.commentChar',
    '@',
  ],
  [
    'a section in another case',
    `[Remote "o"]\n\turl = u\n[Remote "o"] # c\n\tproxy = old\n[remote "o"]\n\tfetch = +a:b\n`,
    'remote.o.proxy',
    'new',
  ],
])('git config, remote remove and a stash beside %s', async (_, text, key, value) => {
  const repo = await pair();
  const { write, config, run, seed, disk } = repo;
  await seed();
  config(text);
  await run('config', key, value);
  await run('remote', 'remove', 'o');
  sameSettings(repo, 'settings');
  write('first', 'x\0y\r\n');
  await run('stash', 'push');
  await run('stash', 'pop');
  expect(Buffer.from(disk.readFileBytesSync('/r/first')).toString()).toBe('x\0y\r\n');
});

it('remote add and remote remove refuse where git refuses', async () => {
  const repo = await pair();
  const { config, compare, run } = repo;
  // git reads the old header `[remote.O]` as remote `o`, and removes neither by it.
  config('[remote.O]\n\turl = u\n[Remote "p"]\n\turl = v\n');
  await compare(2, 'remote', 'remove', 'O');
  await compare(2, 'remote', 'remove', 'none');
  await compare(3, 'remote', 'add', 'p', 'v');
  await compare(3, 'remote', 'add', 'p', 'w');
  await compare(128, 'remote', 'add', 'a b', 'w');
  await run('remote', '-v');
  sameSettings(repo, 'refused');
});

// isomorphic-git reads both settings by itself, and its reader knows no such header.
it.each([
  ['[core] # mine', 'false'],
  ['[user][core]', 'off'],
  ['[core]\t; c', '0'],
])('core.autocrlf and core.filemode under %s count, %s', async (header, off) => {
  const { write, config, run, seed, disk, cwd } = await pair();
  await seed();
  write('new', 'a\r\n');
  config(`${header}\n\tautocrlf = true\n\tfilemode\t= ${off}\n`);
  chmodSync(join(cwd, 'first'), 0o755);
  disk.chmodSync('/r/first', 0o755);
  expect(await run('status', '--porcelain')).toBe('?? new\n');
  const added = makeCtx({ cwd: '/r' });
  expect(await git(['add', 'new'], added.ctx), added.err()).toBe(0);
  const shown = makeCtx({ cwd: '/r' });
  await git(['show', ':new'], shown.ctx);
  expect(shown.out()).toBe('a\n');
});
