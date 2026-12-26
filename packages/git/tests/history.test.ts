/** `log` beside the host's git: which commits, in which order. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, promises, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { makeGit } from '../src/git.ts';

const fs = { promises } as unknown as GitFs;

function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-history-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const git = (args: readonly string[], input?: string): string => {
    const { status, stdout, stderr } = spawnSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      input,
      env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    });
    expect(status, `git ${args.join(' ')}\n${stderr}`).toBe(0);
    return stdout.trim();
  };
  git(['init', '-b', 'main']);
  const log = makeGit({ fs, dir }).log;
  return { dir, git, log };
}

type Random = (below: number) => number;
function random(seed: number): Random {
  let x = seed;
  return (below) => {
    x = (x * 48271) % 2147483647;
    return (x >> 4) % below;
  };
}

/** Commits `c1`…, each on one or more earlier ones, within `dates` seconds, some clocks behind. */
function history(next: Random, size: number, dates: number): string {
  let stream = '';
  for (let i = 1; i <= size; i++) {
    const parents = new Set<number>();
    if (i > 1) parents.add(Math.max(1, i - 1 - next(4)));
    if (i > 2 && next(3) === 0) parents.add(1 + next(i - 1));
    if (i > 3 && next(9) === 0) parents.add(1 + next(i - 1));
    const [from, ...merge] = parents;
    const late = next(4) === 0 ? 0 : Math.floor((i * dates) / size) + next(2);
    const date = 1_700_000_000 + late;
    stream += `commit refs/tags/c${i}\nmark :${i}\ncommitter T <t@example.com> ${date} +0000\ndata 1\nc\n`;
    if (from) stream += `from :${from}\n`;
    for (const parent of merge) stream += `merge :${parent}\n`;
    const path = ['a', 'b', 'd/a', 'd/e/b'][next(4)];
    if (next(6) === 0 && from) stream += `D ${path}\n`;
    else stream += `M ${next(5) ? 100644 : 100755} inline ${path}\ndata 1\n${next(3)}\n`;
    stream += '\n';
  }
  return stream;
}

it.each(Array.from({ length: 24 }, (_, i) => i + 1))('history %i: the log of git', async (seed) => {
  const next = random(seed * 7919);
  const { git, log } = repository();
  const size = 6 + next(30);
  git(['fast-import', '--quiet'], history(next, size, [0, 3, size][seed % 3] as number));
  for (let i = 0; i < 12; i++) {
    const ref = i === 0 ? `c${size}` : `c${1 + next(size)}`;
    const not = i % 3 === 1 ? `c${1 + next(size)}` : undefined;
    const depth = i % 4 === 2 ? next(6) : undefined;
    const filepath = i % 2 === 1 ? ['a', 'd', 'd/e/b', '.', 'no', 'a/b'][next(6)] : undefined;
    const args = [
      ...['log', '--format=%H', not === undefined ? ref : `${not}..${ref}`],
      ...(depth === undefined ? [] : ['-n', `${depth}`]),
      ...(filepath === undefined ? [] : ['--', filepath]),
    ];
    const real = git(args).split('\n').filter(Boolean);
    const range = not === undefined ? ref : `${not}..${ref}`;
    const mine = await log({ ref: range, depth, filepath } as Parameters<typeof log>[0]);
    expect(
      mine.map(({ oid }) => oid),
      args.join(' '),
    ).toEqual(real);
  }
});

it('a shallow clone ends where the fetch ended', async () => {
  const { dir, git } = repository();
  git(['fast-import', '--quiet'], history(random(5), 20, 3));
  git(['branch', 'main', 'c20']);
  git(['clone', '--depth', '3', `file://${dir}`, 'shallow']);
  const real = git(['-C', 'shallow', 'log', '--format=%H']).split('\n');
  const mine = await makeGit({ fs, dir: join(dir, 'shallow') }).log();
  expect(mine.map(({ oid }) => oid)).toEqual(real);
});

it('a range is what the manual says, where clocks far behind mislead git', async () => {
  const { git, log } = repository();
  const line = [100, 1, 2, 3, 4, 5, 6, 7].map(
    (date, i) =>
      `commit refs/tags/c${i}\nmark :${i + 1}\ncommitter T <t@example.com> ${date} +0000\ndata 1\nc\n${i ? `from :${i}\n` : ''}\n`,
  );
  git(['fast-import', '--quiet'], line.join(''));
  git(['merge-base', '--is-ancestor', 'c0', 'c7']);
  expect(git(['log', '--format=%H', 'c7..c0'])).toBe(git(['rev-parse', 'c0']));
  expect(await log({ ref: 'c7..c0' })).toEqual([]);
});

/** Name, seconds, parents, content of `f` ('' is no file). */
type Row = [name: string, date: number, parents: string, f: string];
const behind: Row[] = [
  ['P', 0, '', ''],
  ['Q', 0, '', 'q'],
  ['W', 0, '', 'w'],
  ['M', 1, 'P Q', ''],
  ['X', 2, 'W P', 'w'],
  ['Y', 1, 'X', 'y'],
  ['A', 1, 'Y', 'a'],
  ['B', 2, 'M X', 'b'],
];
const oneSecond: Row[] = [
  ['Z', 0, '', 'z'],
  ['P', 0, 'Z', '2'],
  ['Q', 0, '', '1'],
  ['M', 0, 'Q P', '1'],
  ['X', 0, 'M', '1'],
  ['Y', 0, 'X', '1'],
  ['W', 0, 'Y', '1'],
  ['A', 0, 'W', '1'],
  ['B', 0, 'M Z', 'f'],
];
it.each([
  ['a commit dated before its parent', behind, 'B', 'B M Q'],
  ['all of one second: A reaches Z', oneSecond, 'B Z', 'B'],
])('a path in a range, %s: not as git', async (_name, rows, real, ours) => {
  const { git, log } = repository();
  const stream = rows.map(([name, date, parents, f]) => {
    const [from, merge] = parents.split(' ');
    return [
      `commit refs/tags/${name}\ncommitter T <t@example.com> ${date} +0000\ndata 1\nc`,
      ...(from ? [`from refs/tags/${from}`] : []),
      ...(merge ? [`merge refs/tags/${merge}`] : []),
      f ? `M 100644 inline f\ndata 1\n${f}\n` : 'D f\n',
    ].join('\n');
  });
  git(['fast-import', '--quiet'], stream.join('\n'));
  const ids = (names: string) => names.split(' ').map((name) => git(['rev-parse', name]));
  expect(git(['log', '--format=%H', 'A..B', '--', 'f']).split('\n')).toEqual(ids(real));
  const mine = await log({ ref: 'A..B', filepath: 'f' });
  expect(mine.map(({ oid }) => oid)).toEqual(ids(ours));
});

it('a range with a depth, where a commit found early is left out later', async () => {
  const { git, log } = repository();
  const commits: [name: string, date: number, parents: string][] = [
    ['D', 9, ''],
    ['K', 1, ''],
    ['E', 4, 'D'],
    ['A', 5, 'E'],
    ['B', 10, 'D K'],
  ];
  const stream = commits.map(([name, date, parents]) => {
    const [from, merge] = parents.split(' ');
    return [
      `commit refs/tags/${name}\ncommitter T <t@example.com> ${date} +0000\ndata 1\nc`,
      ...(from ? [`from refs/tags/${from}`] : []),
      ...(merge ? [`merge refs/tags/${merge}`] : []),
      '',
    ].join('\n');
  });
  git(['fast-import', '--quiet'], stream.join('\n'));
  const real = git(['log', '-n', '2', '--format=%H', 'A..B']).split('\n');
  expect(real).toEqual(['B', 'K'].map((name) => git(['rev-parse', name])));
  expect((await log({ ref: 'A..B', depth: 2 })).map(({ oid }) => oid)).toEqual(real);
});
