/** The layout of `--stat` beside the host's git: random names, counts and widths. */
import { expect, it } from 'vitest';
import { quotePath } from '../src/commands/_git-quote.ts';
import {
  type ChangedFile,
  type StatOptions,
  numstatText,
  statText,
} from '../src/commands/_git-stat.ts';
import { Repo, base, native, older } from './_host-git.ts';

/** The same numbers every run. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * below);
  };
}

// Many seeds of few rounds: on a loaded machine sixty rounds take over five seconds.
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);
it.each(SEEDS)('lays out files as git does, seed %i', (seed) => {
  const next = random(seed);
  const r = new Repo(`${base}${seed}`).mkdir('.').git('init', '-q', '-b', 'main');
  const letters = ['a', 'b', '_', '.', '/x', 'é', '新', ' ', 'e\u0301'];
  const wrong: string[] = [];
  for (let i = 0; i < 15; i++) {
    const files: ChangedFile[] = [];
    r.git('rm', '-rqf', '--ignore-unmatch', '.');
    const after: [string, string | Uint8Array][] = [];
    for (let n = 1 + next(4); n > 0; n--) {
      const size = [3, 12, 40, 90][next(4)] as number;
      const part = Array.from({ length: 1 + next(size) }, () => letters[next(letters.length)]);
      const filepath = `${n}${part.join('')}z`;
      if (next(6) === 0) {
        const bytes = [next(20), next(3000)] as const;
        const of = (count: number): string => '\0'.repeat(count + 1);
        r.write(filepath, of(bytes[0]));
        after.push([filepath, of(bytes[1])]);
        if (bytes[0] !== bytes[1]) files.push({ filepath, sizes: [bytes[0] + 1, bytes[1] + 1] });
        continue;
      }
      const most = [3, 60, 200, 2000][next(4)] as number;
      const [deleted, added] = [next(most), next(most)];
      r.write(filepath, '-\n'.repeat(deleted));
      after.push([filepath, '+\n'.repeat(added)]);
      if (deleted + added > 0) files.push({ filepath, lines: { added, deleted } });
    }
    r.git('add', '.');
    for (const [name, text] of after) r.write(name, text as string);
    const bytes = (text: string) => Buffer.from(text).toString('latin1');
    files.sort((a, b) => (bytes(a.filepath) < bytes(b.filepath) ? -1 : 1));
    const pick = <T>(value: T): T | undefined => (next(4) === 0 ? value : undefined);
    const options = Object.fromEntries(
      Object.entries({
        width: pick(next(150) + 1),
        nameWidth: pick(next(60) + 5),
        graphWidth: pick(next(60) + 1),
        count: pick(next(4) + 1),
      }).filter(([, value]) => value !== undefined),
    ) as StatOptions;
    const flags = Object.entries(options).map(
      ([name, value]) =>
        `--stat-${{ width: 'width', nameWidth: 'name-width', graphWidth: 'graph-width', count: 'count' }[name]}=${value}`,
    );
    // Before 2.56 git cut a long name of wide letters in other places.
    for (const high of older ? [true] : [true, false]) {
      const quote = (path: string): string => quotePath(path, high);
      const git = native(r.dir, ['-c', `core.quotePath=${high}`, 'diff', '--stat', ...flags]).out;
      const mine = statText(files, options, { quote, columns: 80 });
      if (mine !== git) wrong.push(`${flags.join(' ')}\n${git}--\n${mine}`);
      const counts = native(r.dir, ['-c', `core.quotePath=${high}`, 'diff', '--numstat']).out;
      expect(numstatText(files, quote)).toBe(counts);
    }
  }
  expect(wrong.slice(0, 4).join('\n=====\n'), `${wrong.length} differ`).toBe('');
});
