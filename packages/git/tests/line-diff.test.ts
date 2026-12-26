/** `git diff` of long and of heavily changed files, beside the host's git. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { lineDiff } from '../src/line-diff.ts';
import type { DiffHunk } from '../src/types.ts';

type Pair = readonly [before: readonly string[], after: readonly string[]];
const text = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('');

/** The hunks of `git diff`, one list a pair. rifty has no indent heuristic, which moves some hunks. */
function gitDiffs(pairs: readonly Pair[]): DiffHunk[][] {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-line-diff-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  for (const side of [0, 1]) {
    mkdirSync(join(dir, `${side}`));
    for (const [n, pair] of pairs.entries())
      writeFileSync(join(dir, `${side}`, `${n}`), text(pair[side] as string[]));
  }
  const { stdout } = spawnSync('git', ['diff', '--no-index', '--no-indent-heuristic', '0', '1'], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    maxBuffer: 2 ** 28,
  });
  const files: DiffHunk[][] = pairs.map(() => []);
  for (const file of stdout.split(/^diff --git /m).slice(1)) {
    const name = Number(/^a\/0\/(\d+) /.exec(file)?.[1]);
    files[name] = file
      .split(/^@@ /m)
      .slice(1)
      .map((hunk) => {
        const [head, ...lines] = hunk.replace(/\n$/, '').split('\n') as [string, ...string[]];
        const [, a, b = '1', c, d = '1'] = /^-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(
          head,
        ) as unknown as string[];
        // Of no lines git names the one above.
        const start = (at: string | undefined, count: string): number =>
          Number(at) + (count === '0' ? 1 : 0);
        return {
          oldStart: start(a, b),
          oldLines: Number(b),
          newStart: start(c, d),
          newLines: Number(d),
          lines,
        };
      });
  }
  return files;
}

function numbers(seed: number): (n: number) => number {
  let x = seed;
  return (n) => {
    x = (x * 48271) % 2147483647;
    return x % n;
  };
}

const changed = (hunks: readonly DiffHunk[]): string[] =>
  hunks.flatMap(({ lines }) => lines.filter((line) => line[0] !== ' '));

/** Lines of the longest common subsequence, by the whole table. */
function common(a: readonly string[], b: readonly string[]): number {
  let below = new Array<number>(b.length + 1).fill(0);
  for (const line of a) {
    const row = [0];
    for (const [j, other] of b.entries())
      row.push(
        line === other
          ? (below[j] as number) + 1
          : Math.max(below[j + 1] as number, row[j] as number),
      );
    below = row;
  }
  return below.at(-1) as number;
}

it('small files: the fewest lines, and the hunks of git', () => {
  const int = numbers(11);
  const pairs = Array.from({ length: 1500 }, (_, n): Pair => {
    const kinds = [2, 5, 30, 1000][n % 4] as number;
    const file = (): string[] => Array.from({ length: int(80) }, () => `${int(kinds)}`);
    const before = file();
    if (n % 5 === 0) return [before, file()];
    const after = before.flatMap((line) => {
      const what = int(12);
      return what === 0 ? [] : what === 1 ? [`${int(kinds)}`, line] : [line];
    });
    return [before, after];
  });
  const git = gitDiffs(pairs);
  for (const [n, [before, after]] of pairs.entries()) {
    const hunks = lineDiff(text(before), text(after));
    expect(hunks, `pair ${n}`).toEqual(git[n]);
    expect(changed(hunks)).toHaveLength(before.length + after.length - 2 * common(before, after));
  }
});

it.each([
  ['git does not look for the fewest', [...'aaaa=aaaa'], [...'====']],
  ['an empty line below the change', ['x', ''], ['y', '']],
  ['the end of a line', ['a', 'x\r', 'b'], ['a', 'x', 'b']],
])('a few lines: %s', (_, before, after) => {
  expect(lineDiff(text(before), text(after))).toEqual(gitDiffs([[before, after]])[0]);
});

const LONG = 25_000;
const lines = (word: (n: number) => string): string[] =>
  Array.from({ length: LONG }, (_, n) => word(n));

it.for<[name: string, pair: () => Pair]>([
  [
    'a few changes',
    () => {
      const before = lines((n) => `line ${n}`);
      const after = before.toSpliced(20_000, 1, 'other').toSpliced(9000, 3).toSpliced(50, 0, 'new');
      return [before, after];
    },
  ],
  ['no line in common', () => [lines((n) => `a${n}`), lines((n) => `b${n}`)]],
  ['the lines turned round', () => [lines((n) => `${n}`), lines((n) => `${LONG - n}`)]],
  [
    'lines of two kinds, in any order',
    () => {
      const int = numbers(5);
      return [lines(() => `${int(2)}`), lines(() => `${int(2)}`)];
    },
  ],
  [
    'lines of 200 kinds, in any order',
    () => {
      const int = numbers(5);
      return [lines(() => `${int(200)}`), lines(() => `${int(200)}`)];
    },
  ],
])('25 000 lines: %s', ([, pair]) => {
  const files = pair();
  const hunks = lineDiff(text(files[0]), text(files[1]));
  expect(hunks).toEqual(gitDiffs([files])[0]);
});
