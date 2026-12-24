/** The commits only one side has. `fixtures/histories/git.json`: live git's `rev-list <from> --not <others>`. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { apart, leftBehind } from '../src/only-in.ts';

interface History {
  /** `date parent…` of each commit; an id is its place. */
  readonly commits: string;
  readonly from: number;
  readonly others: string;
  readonly gives: string;
}
const recorded = JSON.parse(
  readFileSync(new URL('../fixtures/histories/git.json', import.meta.url), 'utf8'),
) as readonly History[];

function history(commits: readonly string[], lost: readonly string[] = []) {
  const reads: string[] = [];
  const read = async (id: string, needed: boolean) => {
    reads.push(id);
    if (lost.includes(id)) {
      if (!needed) return;
      throw new Error(`lost ${id}`);
    }
    const [date, ...parents] = (commits[Number(id)] as string).split(' ');
    return { date: Number(date), parents };
  };
  return { reads, read };
}

const words = (text: string) => text.split(' ').filter(Boolean);
/** `id` and its ancestors, all of them read. */
function whole(commits: readonly string[], ids: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const left = [...ids];
  for (let id = left.pop(); id !== undefined; id = left.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    left.push(...(commits[Number(id)] as string).split(' ').slice(1));
  }
  return seen;
}
const without = (all: Set<string>, others: Set<string>) =>
  [...all].filter((id) => !others.has(id)).length;

it.each(recorded)('$commits: $from without $others', async ({ commits, from, others, gives }) => {
  const list = commits.split(', ');
  const { reads, read } = history(list);
  expect((await leftBehind(String(from), words(others), read)).join(' ')).toBe(gives);
  expect(reads.length).toBe(new Set(reads).size);
  for (const other of words(others)) {
    const [mine, theirs] = [whole(list, [String(from)]), whole(list, [other])];
    expect(await apart(String(from), other, history(list).read)).toEqual({
      ahead: without(mine, theirs),
      behind: without(theirs, mine),
    });
  }
});

/** 0 <- 1 <- … a second apart; `dates` puts some of them elsewhere. */
const line = (count: number, dates: Readonly<Record<number, number>> = {}) =>
  Array.from({ length: count }, (_, i) => `${dates[i] ?? i * 10}${i ? ` ${i - 1}` : ''}`);

it.each([
  ['behind', '9000', '9999', 0, 999],
  ['ahead', '9999', '9990', 9, 9],
  ['the same', '9999', '9999', 0, 0],
])('%s: does not read the whole history', async (_, from, other, ahead, between) => {
  const { reads, read } = history(line(10_000));
  expect(await leftBehind(from, [other], read)).toHaveLength(ahead);
  expect(reads.length).toBeLessThanOrEqual(between + 1 + 40);
  const again = history(line(10_000));
  expect(await apart(from, other, again.read)).toEqual({ ahead, behind: between - ahead });
  expect(again.reads.length).toBeLessThanOrEqual(between + 1 + 40);
});
describe('beside an unrelated branch of 10,000 commits, a day apart', () => {
  // 10000 <- 10001 <- 10002 is ours, 10001 is on a branch.
  const day = 86_400;
  const beside = (after: number, tip = 20) => [
    ...Array.from({ length: 10_000 }, (_, i) => `${i * day}${i ? ` ${i - 1}` : ''}`),
    ...['0', '10 10000', `${tip} 10001`].map((commit) => {
      const [date, ...parents] = commit.split(' ');
      return [Number(date) + (10_000 + after) * day, ...parents].join(' ');
    }),
  ];
  it.each([
    ['ended a month before', beside(30), 10],
    ['ended a day before', beside(1), 20],
    ['ended a month before, our tip dated 1970', beside(30, -10_030 * day), 10],
  ])('%s: reads little', async (_, commits, most) => {
    const { reads, read } = history(commits);
    expect(await leftBehind('10002', ['9999', '10001'], read)).toEqual(['10002']);
    expect(reads.length).toBeLessThanOrEqual(most);
  });
});

describe('a merge of 40 roots holds the commit', () => {
  // 0 <- 1, forty roots newer than both, a merge of all.
  const roots = Array.from({ length: 40 }, (_, i) => `${1000 + i}`);
  const merge = `5000 1 ${roots.map((_, i) => i + 2).join(' ')}`;
  const commits = ['0', '10 0', ...roots, merge, '20 0'];
  it.each([
    ['0', []],
    ['43', ['43']],
  ])('%s', async (from, own) => {
    expect(await leftBehind(from, ['42'], history(commits).read)).toEqual(own);
    const { ahead } = await apart(from, '42', history(commits).read);
    expect(ahead).toBe(own.length);
  });
});

it.each([10, 25])(
  'a clock set back for %i commits: exact, where git stops early',
  async (count) => {
    // The first commit is dated after all of them.
    const { read } = history(line(count + 1, { 0: 5000 }));
    expect(await leftBehind('0', [`${count}`], read)).toEqual([]);
    expect(await apart('0', `${count}`, read)).toEqual({ ahead: 0, behind: count });
  },
);

it.each([
  ['6 days', 6, []],
  // One commit too many, never one too few.
  ['a month', 30, ['0']],
])('a clock %s ahead for the first commit', async (_, days, list) => {
  const { read } = history(line(26, { 0: days * 86_400 }));
  expect(await leftBehind('0', ['25'], read)).toEqual(list);
  expect(await apart('0', '25', read)).toEqual({ ahead: 0, behind: 25 });
  expect(await apart('25', '0', read)).toEqual({ ahead: 25, behind: 0 });
});

it.each([
  ['a side commit', ['99905 9990', '-9000000 10000', '99980 10001'], '10002', '9999', 3, 9],
  ['the tip of the other', ['-9000000 9999'], '9995', '10000', 0, 5],
])(
  'ahead and behind: %s dated 1970 does not make it read all',
  async (_, more, one, other, ahead, behind) => {
    const { reads, read } = history([...line(10_000), ...more]);
    expect(await apart(one, other, read)).toEqual({ ahead, behind });
    expect(reads.length).toBeLessThanOrEqual(30);
  },
);

it('one commit dated 1970 on the other side neither adds to the list nor makes it read all', async () => {
  const { reads, read } = history([
    ...line(10_000),
    ...['-9000000 9999', '100100 10000', '100050 9990', '100060 10002'],
  ]);
  expect(await leftBehind('10003', ['10001'], read)).toEqual(['10003', '10002']);
  expect(reads.length).toBeLessThanOrEqual(60);
});

it('does not stop before a commit of the front that is not known to be theirs', async () => {
  // Days; 5 is ours, 1 is an ancestor of 4 through 3 and 2.
  const days = ['12', '0 0', '0 1', '0 2', '3 3', '0 1'].map((commit) => {
    const [day, ...parents] = commit.split(' ');
    return [Number(day) * 86_400, ...parents].join(' ');
  });
  expect(await leftBehind('5', ['0', '4'], history(days).read)).toEqual(['5']);
});

it('a week of difference is still read through', async () => {
  // 0, dated a week after 3, is an ancestor of it.
  const { read } = history([`${14 * 86_400}`, '10 0', '20 1', `${7 * 86_400} 2`]);
  expect(await leftBehind('0', ['3'], read)).toEqual([]);
});

it('ahead and behind: what one own commit stands on proves nothing for another', async () => {
  // 5 merges 4 and 0; 4 stands on 3, and 0 is an ancestor of 3 through 2 and 1, dated earlier.
  const { read } = history(['100', '5 0', '4 1', '3 2', '50 3', '200 4 0']);
  expect(await apart('5', '3', read)).toEqual({ ahead: 2, behind: 0 });
});

it('reads no further than a short unrelated branch goes', async () => {
  // 10000 <- … <- 10049 is unrelated, as new as the last fifty of the line; 10050 is ours.
  const short = Array.from(
    { length: 50 },
    (_, i) => `${99_500 + i * 10}${i ? ` ${9999 + i}` : ''}`,
  );
  const { reads, read } = history([...line(10_000), ...short, '100000 9999']);
  expect(await leftBehind('10050', ['9999', '10049'], read)).toEqual(['10050']);
  expect(reads.length).toBeLessThanOrEqual(110);
});

// 3 -> 2 -> 1 -> 0 and 4 -> 0.
const torn = ['0', '10 0', '20 1', '30 2', '40 0'];
it('commits left behind: passes over a lost ancestor of the others', async () => {
  // What only the lost commit leads to is not known to be theirs.
  expect(await leftBehind('4', ['3'], history(torn, ['2']).read)).toEqual(['4', '0']);
});
it.each([
  ['the commit itself', '4', '3', '4'],
  ['one of the others', '4', '3', '3'],
  ['its ancestor', '3', '4', '2'],
])('commits left behind: rejects when %s is lost', async (_, from, other, lost) => {
  const { read } = history(torn, [lost]);
  await expect(leftBehind(from, [other], read)).rejects.toThrow(`lost ${lost}`);
});
it.each([
  ['a commit of the other side', '4', '3', '2'],
  ['a commit of this side', '3', '4', '2'],
  ['the parent of one that holds the other', '3', '2', '1'],
  ['the parent of both', '3', '3', '2'],
])('ahead and behind: rejects when %s is lost', async (_, one, other, lost) => {
  const { read } = history(torn, [lost]);
  await expect(apart(one, other, read)).rejects.toThrow(`lost ${lost}`);
});
it('ahead and behind: a commit lost further down is not met', async () => {
  expect(await apart('3', '2', history(torn, ['0']).read)).toEqual({ ahead: 1, behind: 0 });
});
it('ahead and behind: no number when a lost commit hides whose another one is', async () => {
  // 0 is an ancestor of 3 through the lost 1 only, and a parent of 4.
  const commits = ['0', '10 0', '20 1', '30 2', '40 3 0', '50 4'];
  await expect(apart('3', '5', history(commits, ['1']).read)).rejects.toThrow('lost 1');
});
