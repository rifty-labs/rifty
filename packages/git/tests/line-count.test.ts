/** Added and deleted lines, beside `git diff --numstat`. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { countLines } from '../src/line-count.ts';

type Pair = readonly [before: string, after: string];

function numstat(pairs: readonly Pair[], ...options: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-line-count-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  for (const side of [0, 1]) {
    mkdirSync(join(dir, `${side}`));
    for (const [n, pair] of pairs.entries())
      writeFileSync(join(dir, `${side}`, `${n}`), pair[side] as string);
  }
  const args = ['diff', '--no-index', '--numstat', '-z', '--no-renames', ...options, '0', '1'];
  const { stdout } = spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    maxBuffer: 2 ** 26,
  });
  const counts = pairs.map(() => ({ added: 0, deleted: 0 }));
  // Two names after the numbers: the file on each side.
  for (const [, added, deleted, n] of stdout.matchAll(/(\d+)\t(\d+)\t\0[^\0]+\0[^\0]*?(\d+)\0/g))
    counts[Number(n)] = { added: Number(added), deleted: Number(deleted) };
  return counts;
}

const counted = (pairs: readonly Pair[]) =>
  pairs.map(([before, after]) => countLines(Buffer.from(before), Buffer.from(after)));
const rows = (kinds: string): string => kinds.replace(/./g, '$&\n');

it('counts as git where it does not find the fewest lines', () => {
  let x = 17;
  const int = (n: number): number => {
    x = (x * 48271) % 2147483647;
    return x % n;
  };
  const pairs = Array.from({ length: 1000 }, (_, i): Pair => {
    const kinds = [2, 3, 5, 12, 200][i % 5] as number;
    const size = i % 20 === 0 ? 3000 : 60;
    const file = (): string[] => Array.from({ length: 1 + int(size) }, () => `${int(kinds)}\n`);
    const end = i % 4 === 0 ? file() : [];
    return [[...file(), ...end].join(''), [...file(), ...end].join('')];
  });
  pairs.push([rows('aaaa=aaaa'), rows('====')]);
  // Lines equal at the end or the start of both weigh in: without them it is +4 -9, +7 -2.
  pairs.push([rows('aaaa=aaaaxxxxxxx'), rows('====xxxxxxx')]);
  pairs.push([rows('1111'), rows('1bc0f1abb')]);
  const git = numstat(pairs);
  expect(git).not.toEqual(numstat(pairs, '--minimal'));
  expect(counted(pairs)).toEqual(git);
});

it('a last line without its newline is another line; an empty file; other bytes', () => {
  const pairs: Pair[] = [
    ['a\nb', 'a\nb\n'],
    ['', 'a'],
    ['a\nb\n', ''],
    ['a\r\nb\n', 'a\nb\n'],
    ['\ufeffa\n', 'a\n'],
  ];
  expect(counted(pairs)).toEqual(numstat(pairs));
  const [before, after] = [Buffer.from([0xe9, 10]), Buffer.from([0xe8, 10])];
  expect(countLines(before, after)).toEqual({ added: 1, deleted: 1 });
});
