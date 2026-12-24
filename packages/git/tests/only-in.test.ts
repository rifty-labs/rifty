/** The commits only one side has: random histories beside live git's `rev-list <from> --not <others>`. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { onlyIn } from '../src/only-in.ts';

interface History {
  /** `date parent…` of each commit; an id is its place. */
  readonly commits: string;
  readonly from: number;
  readonly others: string;
  readonly gives: string;
}
const recorded = JSON.parse(
  readFileSync(new URL('./fixtures/histories.git.json', import.meta.url), 'utf8'),
) as readonly History[];

function history(commits: readonly string[], lost: readonly string[] = []) {
  const reads: string[] = [];
  const read = async (id: string, mayBeLost: boolean) => {
    reads.push(id);
    if (lost.includes(id)) {
      if (mayBeLost) return;
      throw new Error(`lost ${id}`);
    }
    const [date, ...parents] = (commits[Number(id)] as string).split(' ');
    return { date: Number(date), parents };
  };
  return { reads, read };
}

it.each(recorded)('$commits: $from without $others', async ({ commits, from, others, gives }) => {
  const { reads, read } = history(commits.split(', '));
  expect((await onlyIn(String(from), others.split(' ').filter(Boolean), read)).join(' ')).toBe(
    gives,
  );
  expect(reads.length).toBe(new Set(reads).size);
});

it.each([
  ['behind', '9000', '9999', 0, 999],
  ['ahead', '9999', '9990', 9, 9],
  ['the same', '9999', '9999', 0, 0],
])('%s: does not read the whole history', async (_, from, other, count, between) => {
  const { reads, read } = history(
    Array.from({ length: 10_000 }, (_, i) => (i ? `${i * 10} ${i - 1}` : '0')),
  );
  expect(await onlyIn(from, [other], read)).toHaveLength(count);
  expect(reads.length).toBeLessThanOrEqual(between + 1 + 40);
});

// 3 -> 2 -> 1 -> 0 and 4 -> 0.
const torn = ['0', '10 0', '20 1', '30 2', '40 0'];
it('passes over a lost ancestor of the others', async () => {
  // What only the lost commit leads to is not known to be theirs.
  expect(await onlyIn('4', ['3'], history(torn, ['2']).read)).toEqual(['4', '0']);
});
it.each([
  ['the commit itself', '4', '3', '4'],
  ['one of the others', '4', '3', '3'],
  ['its ancestor', '3', '4', '2'],
])('rejects when %s is lost', async (_, from, other, lost) => {
  await expect(onlyIn(from, [other], history(torn, [lost]).read)).rejects.toThrow(`lost ${lost}`);
});
