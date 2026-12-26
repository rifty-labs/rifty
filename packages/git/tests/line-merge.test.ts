/** Files merged line by line, beside what the host's `git merge` leaves on the disk. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { mergeLines } from '../src/line-merge.ts';
import { needsGit254 } from './_host-git.ts';

type Versions = Record<'base' | 'ours' | 'theirs', string>;

/** One merge of all the cases, a file each. */
function gitMerge(cases: Versions[]): { clean: boolean; text: string }[] {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-line-merge-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const env = { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
      cwd: dir,
      encoding: 'latin1',
      env,
    });
  const commit = (side: keyof Versions) => {
    for (const [i, version] of cases.entries())
      writeFileSync(join(dir, `${i}`), version[side], 'latin1');
    git('add', '-A');
    expect(git('commit', '--allow-empty', '-m', side).stderr).toBe('');
  };
  git('init', '-b', 'main');
  git('config', 'maintenance.auto', 'false');
  commit('base');
  git('checkout', '-b', 'side');
  commit('theirs');
  git('checkout', 'main');
  commit('ours');
  git('merge', 'side');
  const conflicts = new Set(git('diff', '--name-only', '--diff-filter=U').stdout.split('\n'));
  return cases.map((_, i) => ({
    clean: !conflicts.has(`${i}`),
    text: readFileSync(join(dir, `${i}`), 'latin1'),
  }));
}

function expectGits(cases: Versions[]): void {
  const real = gitMerge(cases);
  for (const [i, { base, ours, theirs }] of cases.entries()) {
    const bytes = [base, ours, theirs].map((side) => Buffer.from(side, 'latin1'));
    const [old, one, two] = bytes as [Buffer, Buffer, Buffer];
    const { clean, bytes: merged } = mergeLines(old, one, two, { ours: 'HEAD', theirs: 'side' });
    const mine = { clean, text: Buffer.from(merged).toString('latin1') };
    expect(mine, JSON.stringify(cases[i], null, 1)).toEqual(real[i]);
  }
}

const json = (values: unknown): string => `${JSON.stringify(values, null, 2)}\n`;
const ids = (...all: string[]): string => json(all.map((id) => ({ id })));

it('JSON lists with equal entries', () => {
  expectGits([
    // One B is new here, and A gone there.
    { base: json([...'ABCZ']), ours: json([...'ABBCZ']), theirs: json([...'BBCZ']) },
    // Both add x, one of them y after it: a conflict.
    { base: ids('a', 'b'), ours: ids('x', 'b'), theirs: ids('x', 'y', 'b') },
  ]);
});

it('a conflict is made smaller by the rare lines, not by the most', () => {
  const rows = (kinds: string): string => kinds.replace(/./g, '$&\n');
  expectGits([{ base: rows('sxt'), ours: rows('sc}at'), theirs: rows('s}}aat') }]);
});

/** Lines that repeat, as braces and blanks in a source do: which of them are the same is a choice. */
it.for<[string, string[], number, number]>([
  ['few kinds of lines', ['}', '', 'a', 'b', 'c'], 10, 600],
  ['a source', ['}', '', '  }', '  return;', ...Array.from('abcdefgh', (c) => `${c}();`)], 40, 300],
  ['one line met more than 64 times', ['0'], 90, 100],
  ['two such lines', ['0', '1'], 400, 300],
])('%s', ([, kinds, length, count], context) => {
  needsGit254(context);
  let x = 11;
  const int = (n: number): number => {
    x = (x * 48271) % 2147483647;
    return x % n;
  };
  const line = (): string => kinds[int(kinds.length)] as string;
  const edited = (lines: string[]): string[] => {
    const made = [...lines];
    for (let i = int(3); i >= 0; i--) {
      const at = int(made.length + 1);
      if (int(3) === 0) made.splice(at, 1 + int(2));
      else made.splice(at, int(2), int(3) === 0 ? `new ${int(4)}` : line());
    }
    return made;
  };
  const cases = Array.from({ length: count }, () => {
    const lines = Array.from({ length: 1 + int(length) }, line);
    const end = int(4) === 0 ? '\r\n' : '\n';
    const whole = (all: string[]) => all.join(end) + (int(8) === 0 ? '' : end);
    return { base: whole(lines), ours: whole(edited(lines)), theirs: whole(edited(lines)) };
  });
  expectGits(cases);
});

it('two kinds of lines, each met more than 64 times', () => {
  const rows = (kinds: string): string => kinds.replace(/./g, '$&\n');
  const base = 'aabb'.repeat(33);
  const same = 'a'.repeat(300);
  expectGits([
    {
      base: rows(base),
      ours: rows(`${base.slice(0, 90)}ab${base.slice(93)}`),
      theirs: rows(`${base.slice(0, 90)}a${base.slice(91)}`),
    },
    { base: rows(same), ours: rows('b'.repeat(257) + same), theirs: rows(`${same}t`) },
    {
      base: rows(base),
      ours: rows(`${base.slice(0, 88)}aaab${base.slice(92)}`),
      theirs: rows(`${base.slice(0, 88)}abb${base.slice(92)}`),
    },
    // Lines the other side has not are out of the search.
    {
      base: rows('a'.repeat(65)),
      ours: rows('xxxxxaaxxxxx'),
      theirs: rows(`aya${'a'.repeat(63)}`),
    },
    // As dear from both ends where git gives up.
    {
      base: rows('a'.repeat(257) + 'b'.repeat(257)),
      ours: rows('b'.repeat(257) + 'a'.repeat(257)),
      theirs: rows(`${'a'.repeat(257)}${'b'.repeat(256)}yb`),
    },
  ]);
});

/** One side has every id new: brackets and equal fields are all that is left to go by. */
it.each([
  ['a JSON list', (id: string) => ['  {', `    "id": "${id}"`, '  },']],
  [
    'a lock file',
    (id: string) => [
      '',
      `    ${id}: {`,
      `      "integrity": "${id}"`,
      '      "dev": true',
      '    },',
    ],
  ],
])('%s, every id new', (_, entry) => {
  const before = Array.from({ length: 70 }, (_, i) => entry(`a${i}`));
  const after = before.map((_, i) => entry(`b${i}`));
  const text = (entries: string[][]): string => entries.flat().join('\n');
  const cases: Versions[] = [];
  for (let at = 0; at < 12; at++) {
    for (const gone of [0, 1, 2]) {
      const ours = text(after.toSpliced(3, gone));
      const edits = [
        before.toSpliced(at, 0, ['  // note']),
        before.toSpliced(at, 1),
        before.toSpliced(at, 0, entry('new')),
        before.toSpliced(40 + at, 1).toSpliced(at, 0, entry('new')),
      ];
      const base = text(before);
      for (const edited of edits) cases.push({ base, ours, theirs: text(edited) });
    }
  }
  expectGits([
    ...cases,
    ...cases.map(({ base, ours, theirs }) => ({ base, ours: theirs, theirs: ours })),
  ]);
});

it('150,000 lines', () => {
  const lines = Array.from({ length: 150_000 }, (_, i) => `line ${i}\n`);
  const base = lines.join('');
  expectGits([
    { base, ours: lines.with(12, 'A\n').join(''), theirs: lines.with(-2, 'B\n').join('') },
  ]);
});
