import { expect, it } from 'vitest';
import { countLines } from '../src/line-count.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The textbook table: what a shortest edit keeps. */
function kept(a: readonly string[], b: readonly string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const line of a) {
    const next = [0];
    b.forEach((other, j) => {
      const [skipA, skipB, both] = [row[j + 1] ?? 0, next[j] ?? 0, row[j] ?? 0];
      next.push(line === other ? both + 1 : Math.max(skipA, skipB));
    });
    row = next;
  }
  return row.at(-1) ?? 0;
}

it('counts a shortest edit, also past 32 lines and with lines that repeat', () => {
  let seed = 1;
  const random = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  for (let round = 0; round < 300; round++) {
    const words = 1 + random(60);
    const side = () => Array.from({ length: random(200) }, () => `${random(words)}\n`);
    const [a, b] = [side(), side()];
    const same = kept(a, b);
    expect(countLines(bytes(a.join('')), bytes(b.join('')))).toEqual({
      added: b.length - same,
      deleted: a.length - same,
    });
  }
});

it('a last line without its newline is another line; two files of 20000 lines in another order', () => {
  expect(countLines(bytes('a\nb'), bytes('a\nb\n'))).toEqual({ added: 1, deleted: 1 });
  expect(countLines(bytes(''), bytes('a'))).toEqual({ added: 1, deleted: 0 });
  const order = (step: number) =>
    bytes(Array.from({ length: 20000 }, (_, i) => `${(i * step) % 20011}\n`).join(''));
  const { added, deleted } = countLines(order(7919), order(10477));
  expect(added).toBe(deleted);
});
