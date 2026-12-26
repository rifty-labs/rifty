/** Long changes among lines too common for the histogram, beside `git diff --histogram`. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { diffLines } from '../src/diff-lines.ts';
import { needsGit254 } from './_host-git.ts';

function gitDiff(before: string[], after: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-shortest-diff-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, 'a'), before.join(''));
  writeFileSync(join(dir, 'b'), after.join(''));
  // Whole files: with less around a change git drops their equal ends first, which a merge does not.
  const options = ['--no-index', '--histogram', '--no-indent-heuristic', '-U999999'];
  const { stdout } = spawnSync('git', ['diff', ...options, 'a', 'b'], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    maxBuffer: 2 ** 26,
  });
  const changes: { at: number; to: number; before: number; after: number }[] = [];
  let [at, to] = [0, 0];
  for (const run of stdout
    .slice(stdout.indexOf('\n@@') + 1)
    .match(/^(?: .*\n)+|^(?:[-+].*\n)+/gm) ?? []) {
    const gone = run.match(/^[- ]/gm)?.length ?? 0;
    const come = run.match(/^[+ ]/gm)?.length ?? 0;
    if (run[0] !== ' ') changes.push({ at, to, before: gone, after: come });
    at += gone;
    to += come;
  }
  return changes;
}

function numbers(seed: number): (n: number) => number {
  let x = seed;
  return (n) => {
    x = (x * 48271) % 2147483647;
    return x % n;
  };
}

it.for<[number, number]>([
  [500, 42],
  [1000, 42],
  [5000, 42],
  [5000, 4],
])('blocks that moved, %i lines each, seed %i', ([size, seed], context) => {
  needsGit254(context);
  const int = numbers(seed);
  const noise = (n: number): string[] => Array.from({ length: n }, () => `${int(2)}\n`);
  const blocks = [noise(size), noise(size), noise(size)];
  const file = (): string[] =>
    [0, 1, 2, 3, 4].flatMap(() => [...noise(int(size)), ...(blocks[int(3)] as string[])]);
  const [before, after] = [file(), file()];
  expect(diffLines(before, after, 'rare')).toEqual(gitDiff(before, after));
});

it('common lines among lines the other file has not', () => {
  const int = numbers(7);
  for (let i = 0; i < 40; i++) {
    const every = 4 + int(8);
    const file = (own: string): string[] =>
      Array.from({ length: 500 + int(1500) }, (_, k) => {
        const crowd = k % 700 > 300 && k % 700 < 480;
        return crowd || k % every === 0 || int(50) === 0 ? '}\n' : `${own}${k}\n`;
      });
    const [before, after] = [file('a'), file('b')];
    expect(diffLines(before, after, 'rare')).toEqual(gitDiff(before, after));
  }
});

it('a group that reaches both the one above and the one below', () => {
  const file = (end: string): string[] =>
    [...[...'0123'].map((kind) => kind.repeat(66)).join(''), ...end].map((kind) => `${kind}\n`);
  const [before, after] = [file('10132303230211'), file('2310121')];
  expect(diffLines(before, after, 'rare')).toEqual(gitDiff(before, after));
});

it('a line met 64 times is still an anchor', () => {
  const file = (text: string): string[] => [...text].map((line) => `${line}\n`);
  const many = '='.repeat(64);
  const [before, after] = [file(`aa${many}`), file(`=b${many}b`)];
  expect(diffLines(before, after, 'rare')).toEqual(gitDiff(before, after));
});

// Two groups that came to face each other are compared again; each of these turns on when.
it.for([
  ['abc', 'cac', 'it moved'],
  ['bababaababaababaabaabbbb', 'bbabaababa', 'it stayed, and took in another'],
  ['baaaaaababa', 'bbbbba', 'neither: not again'],
  ['aaabbaaba', 'aabbbaba', 'a group below lines just kept'],
] as const)('%s and %s: %s', ([before, after], context) => {
  needsGit254(context);
  const [a, b] = [before, after].map((text) => [...text].map((line) => `${line}\n`)) as [
    string[],
    string[],
  ];
  expect(diffLines(a, b, 'rare')).toEqual(gitDiff(a, b));
});
