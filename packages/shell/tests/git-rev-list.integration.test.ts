/** `git rev-list` beside the host's git: `A`, `^A`, `A..B`, `-n`, `--grep`, `--count` (A15). */
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, native, session } from './_host-git.ts';

const ZERO = '0'.repeat(40);
const NONE = '1'.repeat(40);
let EMPTY_TREE = '';

beforeAll(() => {
  const repo = new Repo(base).mkdir('.').git('init', '-qb', 'main');
  EMPTY_TREE = native(base, ['write-tree']).out.trim();
});

const rl = (...args: string[]) => ['rev-list', ...args];
/** One commit per entry, at `refs/heads/c<i>`; `date`: committer and author, in seconds. */
type Planned = { parents: number[]; date: number; message: string };
function build(r: Repo, commits: readonly Planned[]): Repo {
  const oids: string[] = [];
  for (const [i, { parents, date, message }] of commits.entries()) {
    const when = `${1600000000 + date} +0000`;
    const env = { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
    const ps = parents.flatMap((p) => ['-p', oids[p] as string]);
    const made = native(r.dir, ['commit-tree', EMPTY_TREE, ...ps, '-m', message], env);
    if (made.code !== 0) throw new Error(made.err);
    oids.push(made.out.trim());
    r.git('update-ref', `refs/heads/c${i}`, oids[i] as string);
  }
  return r.git('update-ref', 'refs/heads/main', oids.at(-1) as string);
}

const LINE: Planned[] = [
  { parents: [], date: 0, message: 'one' },
  { parents: [0], date: 60, message: 'WIP two\n\nbody line' },
  { parents: [1], date: 120, message: 'three' },
];

it('the commits of a revision, a range and a negation, as many as -n says', async () => {
  const { rifty, git } = await session(
    (r) => build(r, LINE),
    [
      rl('HEAD'),
      rl('main', 'c1'),
      rl('c0..c2'),
      rl('c2~2..'),
      rl('..c1'),
      rl('^c1', 'HEAD'),
      rl('^HEAD'),
      rl('-n', '1', 'HEAD'),
      rl('-n2', 'HEAD'),
      rl('-1', 'HEAD'),
      rl('--max-count=0', 'HEAD'),
      rl('--max-count', '-1', 'HEAD'),
      rl('-n', ' +2', 'HEAD'),
      rl('--count', 'HEAD'),
      rl('HEAD', '--count', '-n', '2'),
      rl('--count', '^HEAD'),
      rl('--end-of-options', 'HEAD'),
      rl('HEAD', '--'),
    ],
  );
  expect(git.said[2]).toMatchObject({ code: 0, out: expect.stringMatching(/^(\w{40}\n){2}$/) });
  expect(rifty).toEqual(git);
});

it('--grep: any line of the message, the blank one above it too', async () => {
  const { rifty, git } = await session(
    (r) => build(r, LINE),
    [
      rl('-n', '1', '--grep', '^WIP', 'HEAD'),
      rl('--grep=body', 'HEAD'),
      rl('--grep=^b', '--grep=three', 'HEAD'),
      rl('--grep=^$', 'HEAD'),
      rl('--grep=', 'HEAD'),
      rl('--count', '--grep=zzz', 'HEAD'),
      rl('--grep=W\\(I\\)P', 'HEAD'),
      rl('--grep=one\\|three', 'HEAD'),
      rl('--grep=W(I)P', 'HEAD'),
      // Each line of the argument is a pattern of its own, an empty one too.
      rl('--grep=one\nthree', 'HEAD'),
      rl('-n', '1', '--grep', '^WIP\n^fixup', 'HEAD'),
      rl('--count', '--grep=zzz\n', 'HEAD'),
    ],
  );
  expect(git.said[3]).toMatchObject({ out: expect.stringMatching(/^(\w{40}\n){3}$/) });
  expect(git.said[9]).toMatchObject({ out: expect.stringMatching(/^(\w{40}\n){2}$/) });
  expect(rifty).toEqual(git);
  // `rev-list` reads no `grep.*` setting: basic, whatever they say (`log` reads them).
  const settings = [
    ['grep.patternType', 'extended'],
    ['grep.extendedRegexp', 'true'],
    ['grep.patternType', 'fixed'],
    ['grep.patternType', 'perl'],
  ] as const;
  for (const setting of settings) {
    const line = rl('--grep=W(I)P', '--grep=^(one|three)$', '--grep=W.P', 'HEAD');
    const pair = await session((r) => build(r, LINE).git('config', ...setting), [line]);
    expect(pair.git.said[0]).toMatchObject({ code: 0, out: expect.stringMatching(/^\w{40}\n$/) });
    expect(pair.rifty).toEqual(pair.git);
  }
});

it('what git does not take, and revisions it does not know', async () => {
  const { rifty, git } = await session(
    (r) => build(r, LINE),
    [
      rl(),
      rl('--count'),
      rl('--grep'),
      rl('--grep', 'HEAD'),
      rl('-n'),
      rl('-n', 'x', 'HEAD'),
      rl('--max-count'),
      rl('--max-count=2x', 'HEAD'),
      rl('nope'),
      rl('nope..HEAD'),
      rl('^nope', 'HEAD'),
      rl(`${ZERO}..HEAD`),
      rl(`HEAD..${NONE}`),
      rl(NONE),
      rl(`^${NONE}`, 'HEAD'),
    ],
  );
  expect(git.said[0]).toMatchObject({ code: 129, err: expect.stringContaining('limiting output') });
  expect(rifty).toEqual(git);
});

it('an unborn branch has no commits to list', async () => {
  const { rifty, git } = await session((r) => r, [rl('HEAD'), rl('--count', 'HEAD')]);
  expect(rifty).toEqual(git);
});

it('what git has and rifty lacks is refused by name', async () => {
  const { rifty } = await session(
    (r) => build(r, LINE).write('file', 'x\n').git('tag', 'tree', 'HEAD^{tree}'),
    [
      rl('--reverse', 'HEAD'),
      rl('--all'),
      rl('--max-parents=1', 'HEAD'),
      rl('c0...c2'),
      rl('HEAD', '--', 'file'),
      rl('file'),
      rl('tree'),
      rl('HEAD', '--', 'nope'),
      rl('--grep=[', 'HEAD'),
    ],
  );
  const named = [
    'reverse',
    'all',
    'max-parents',
    'symmetric-difference (c0...c2)',
    'path',
    'path',
    'non-commit (tree)',
    'path',
    'grep.invalid ([)',
  ];
  expect(rifty.said).toMatchObject(
    named.map((what) => ({ code: 128, out: '', err: `Not implemented: git.rev-list.${what}\n` })),
  );
});

/** mulberry32: the same histories on every run, so a red names its seed. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MESSAGES = [
  'WIP start',
  'fix it',
  'feat: WIP later',
  'body\n\nWIP inside',
  'one',
  'x\n\n\nlast',
];
const GREPS = ['^WIP', 'WIP', 'it$', '^$', 'x\\|one', 'b.dy'];

/** Merges, several roots and dates that tie or run backwards: git's order among them. */
function generated(seed: number): { commits: Planned[]; lines: string[][] } {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const count = 6 + Math.floor(next() * 15);
  const commits: Planned[] = [];
  for (let i = 0; i < count; i++) {
    const earlier = (): number => Math.max(0, i - 1 - Math.floor(next() * Math.min(i, 4)));
    const roll = next();
    const parents =
      i === 0 || roll < 0.12
        ? []
        : roll < 0.4 && i > 1
          ? [...new Set([i - 1, earlier(), ...(roll < 0.15 ? [earlier()] : [])])]
          : [earlier()];
    commits.push({ parents, date: Math.floor(next() * 4) * 60, message: pick(MESSAGES) });
  }
  // Later commits more often: they have more history behind them.
  const name = (): string => `c${count - 1 - Math.floor(next() ** 2 * count)}`;
  const lines: string[][] = [rl('main')];
  for (let n = 0; n < 12; n++) {
    const word = (): string => {
      const roll = next();
      return roll < 0.5 ? name() : roll < 0.8 ? `${name()}..${name()}` : `^${name()}`;
    };
    const words = Array.from({ length: 1 + Math.floor(next() * 3) }, word);
    const options = [
      ...(next() < 0.2 ? ['-n', String(Math.floor(next() * 6))] : []),
      ...(next() < 0.3 ? [`--grep=${pick(GREPS)}`] : []),
      ...(next() < 0.15 ? [`--grep=${pick(GREPS)}`] : []),
      ...(next() < 0.2 ? ['--count'] : []),
    ];
    lines.push(rl(...options, ...words));
  }
  return { commits, lines };
}

it.each(Array.from({ length: 32 }, (_, seed) => seed + 1))(
  'generated history %i: the same commits, in the same order',
  async (seed) => {
    const { commits, lines } = generated(seed);
    const { rifty, git } = await session((r) => build(r, commits), lines);
    expect(rifty).toEqual(git);
  },
);
