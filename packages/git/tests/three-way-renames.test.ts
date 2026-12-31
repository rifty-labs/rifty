/** Random pairs of branches with renamed files and directories: where git stops, `threeWay` does too. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, promises, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { threeWay } from '../src/three-way.ts';

type Files = Map<string, string>;
const fs = { promises } as unknown as GitFs;

/** The same numbers for the same seed. */
function random(seed: number) {
  let state = seed;
  const below = (n: number): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  return { below, pick: <T>(from: readonly T[]): T => from[below(from.length)] as T };
}

const DIRS = ['', 'a/', 'a/b/', 'a/b/c/', 'd/', 'd/b/', 'e/'];
const text = (id: number) => Array.from({ length: 9 }, (_, i) => `file ${id} line ${i}\n`).join('');

/** `twins`: few contents, so that many files are alike; else every file has its own. */
function branches(
  seed: number,
  twins: boolean,
  shared: boolean,
): [base: Files, ours: Files, theirs: Files] {
  const { below, pick } = random(seed);
  let made = 0;
  const content = (): string => {
    if (!twins) return text(made++);
    return pick([text(0), text(1), text(2), '', text(0).replace('line 3', 'x')]);
  };
  const edit = (was: string): string =>
    was
      .split('\n')
      .map((line) => (below(3) === 0 ? `edit ${made++}` : line))
      .join('\n');
  const name = (): string => {
    const dir = `${pick(DIRS)}${below(7) === 0 ? `n${below(3)}/` : ''}`;
    return `${dir}${twins ? pick(['f', 'g', 'h']) : `m${made++}`}`;
  };
  const free = (files: Files, path: string): boolean =>
    [...files.keys()].every(
      (other) => other !== path && !other.startsWith(`${path}/`) && !path.startsWith(`${other}/`),
    );
  const base: Files = new Map();
  for (let i = 5 + below(7); i > 0; i--) {
    const path = name();
    if (free(base, path)) base.set(path, content());
  }
  const change = (from: Files): Files => {
    const files = new Map(from);
    const move = (from: string, to: string, change = false): void => {
      const was = files.get(from);
      if (was === undefined || !free(files, to)) return;
      files.delete(from);
      files.set(to, change ? edit(was) : was);
    };
    for (let i = 1 + below(6); i > 0; i--) {
      const paths = [...files.keys()];
      const what = below(10);
      if (what < 3) {
        const path = name();
        if (free(files, path)) files.set(path, content());
      } else if (what < 5) {
        const dir = pick(DIRS.slice(1));
        const to = pick(['a/', 'e/b/', 'f/', 'f/b/', '']);
        for (const path of paths) if (path.startsWith(dir)) move(path, to + path.slice(dir.length));
      } else if (paths.length === 0) continue;
      else if (what < 6) files.delete(pick(paths));
      else {
        const path = pick(paths);
        const kept = pick(DIRS) + path.slice(path.lastIndexOf('/') + 1);
        move(path, below(2) ? kept : name(), below(2) === 0);
      }
    }
    return files;
  };
  // As after a cherry-pick: what both have.
  const start = shared ? change(base) : base;
  return [base, change(start), change(start)];
}

it.each([
  ['own contents', 1, false, undefined],
  ['like contents', 2, true, undefined],
  ['own contents, a limit of 1', 3, false, '1'],
  ['like contents, a limit of 2', 4, true, '2'],
] as const)('%s: stops where git does', { timeout: 60_000 }, async (_, seed, twins, limit) => {
  const COUNT = 200;
  const dir = mkdtempSync(join(tmpdir(), 'rifty-renames-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const env = { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' };
  const run = (args: string[], input?: string) =>
    spawnSync('git', args, { cwd: dir, env, input, encoding: 'utf8', maxBuffer: 2 ** 28 });
  const git = (args: string[], input?: string): string => {
    const { status, stdout, stderr } = run(args, input);
    expect(status, stderr).toBe(0);
    return stdout;
  };
  git(['init', '-q', '-b', 'main']);
  if (limit) git(['config', 'merge.renameLimit', limit]);
  const cases = Array.from({ length: COUNT }, (_, i) =>
    branches(seed * 10_000 + i, twins, i % 2 === 1),
  );
  const stream = cases.flatMap((files, i) =>
    files.flatMap((all, side) => [
      `commit refs/heads/${'bot'[side]}${i}\ncommitter T <t@e> 1700000000 +0000\ndata 0\n\n`,
      ...[...all].map(([path, data]) => `M 100644 inline ${path}\ndata ${data.length}\n${data}\n`),
    ]),
  );
  git(['fast-import', '--quiet'], stream.join(''));
  const ids = new Map(
    git(['for-each-ref', '--format=%(refname:short) %(objectname)'])
      .trim()
      .split('\n')
      .map((line) => line.split(' ') as [string, string]),
  );
  const listed = (tree: string): Files =>
    new Map(
      git(['ls-tree', '-r', '-z', tree])
        .split('\0')
        .filter(Boolean)
        .map((line) => [line.slice(line.indexOf('\t') + 1), line.split(' ')[2]!.split('\t')[0]!]),
    );
  const seen = { stopped: 0, merged: 0 };
  const missed: number[] = [];
  const needless: number[] = [];
  for (let i = 0; i < COUNT; i++) {
    const [base, ours, theirs] = [...'bot'].map((side) => ids.get(`${side}${i}`)) as [
      string,
      string,
      string,
    ];
    const real = run(['merge-tree', '--write-tree', `--merge-base=${base}`, ours, theirs]);
    const mine = await threeWay({ fs, dir }, { base, ours, theirs }, { ours: 'o', theirs: 't' });
    const refused = mine.conflicts.length + mine.unsupported.length > 0;
    const warned = mine.renameConflicts.length > 0;
    seen[real.status ? 'stopped' : 'merged']++;
    if (real.status && !refused && !warned) missed.push(i);
    if (real.status || refused) continue;
    const files = listed(ours);
    for (const [path, entry] of mine.entries) {
      if (entry) files.set(path, entry.oid);
      else files.delete(path);
    }
    const same = JSON.stringify([...files].sort());
    const other = JSON.stringify([...listed(real.stdout.split('\n')[0]!)].sort());
    if (!warned) expect(same, `pair ${i}`).toBe(other);
    // Files alike leave open which one git pairs.
    else if (!twins && same === other) needless.push(i);
  }
  expect({ missed, needless }).toEqual({ missed: [], needless: [] });
  expect(Math.min(seen.stopped, seen.merged)).toBeGreaterThan(COUNT / 10);
});
