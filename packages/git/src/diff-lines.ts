/** Which lines changed between two files, as `git merge` sees it: its histogram diff. */
import { keepMost } from './shortest-edit.ts';

/** `before` lines from index `at` on are replaced by `after` lines from index `to` of the other list. */
export interface Change {
  readonly at: number;
  readonly to: number;
  readonly before: number;
  readonly after: number;
}

/** A line met more often is no anchor. */
const RARE = 64;

export function diffLines(before: readonly string[], after: readonly string[]): Change[] {
  const numbers = new Map<string, number>();
  const numbered = (lines: readonly string[]): Int32Array =>
    Int32Array.from(lines, (line) => {
      const known = numbers.get(line) ?? numbers.size;
      if (known === numbers.size) numbers.set(line, known);
      return known;
    });
  const [a, b] = [numbered(before), numbered(after)];
  const changedA = new Uint8Array(a.length).fill(1);
  const changedB = new Uint8Array(b.length).fill(1);
  keepRare(a, b, changedA, changedB, numbers.size);
  const goneB = groupsOf(changedB);
  const settledA = settle(a, groupsOf(changedA), goneB);
  const settledB = settle(b, goneB, settledA);

  const changes: Change[] = [];
  for (let i = 0, j = 0, at = 0, to = 0; i < settledA.length || j < settledB.length; ) {
    const [mine, other] = [settledA[i], settledB[j]];
    const gap = Math.min(mine?.gap ?? a.length, other?.gap ?? b.length);
    const lines = mine?.gap === gap ? mine.size : 0;
    const others = other?.gap === gap ? other.size : 0;
    changes.push({ at: gap + at, to: gap + to, before: lines, after: others });
    if (lines) i++;
    if (others) j++;
    at += lines;
    to += others;
  }
  return changes;
}

/** Changed lines in a row, with `gap` kept lines above them. */
interface Group {
  readonly gap: number;
  readonly size: number;
}

/** Keeps the longest block with a rare line, then does the same above and below it. */
function keepRare(
  a: Int32Array,
  b: Int32Array,
  changedA: Uint8Array,
  changedB: Uint8Array,
  kinds: number,
): void {
  const tally = new Int32Array(kinds);
  const first = new Int32Array(kinds).fill(a.length);
  // The next place of the same line in `a`.
  const next = new Int32Array(a.length);
  for (let i = a.length - 1; i >= 0; i--) {
    next[i] = first[a[i] as number] as number;
    first[a[i] as number] = i;
  }

  const regions = [{ a0: 0, a1: a.length, b0: 0, b1: b.length }];
  for (let region = regions.pop(); region; region = regions.pop()) {
    const { a0, a1, b0, b1 } = region;
    if (a0 === a1 || b0 === b1) continue;
    for (let i = a1 - 1; i >= a0; i--) {
      (tally[a[i] as number] as number)++;
      first[a[i] as number] = i;
    }
    let common = false;
    let [at, to, length, rarity] = [0, 0, 1, RARE + 1];
    for (let j = b0, below = j; j < b1; j = below) {
      below = j + 1;
      const line = b[j] as number;
      const places = tally[line] as number;
      if (places === 0) continue;
      common = true;
      if (places > rarity) continue;
      for (let i = first[line] as number, end = 0; i < a1; i = next[i] as number) {
        if (i < end) continue;
        let rarest = places;
        let start = i;
        const shift = j - i;
        while (start > a0 && start + shift > b0 && a[start - 1] === b[start + shift - 1]) {
          start--;
          rarest = Math.min(rarest, tally[a[start] as number] as number);
        }
        end = i + 1;
        while (end < a1 && end + shift < b1 && a[end] === b[end + shift]) {
          rarest = Math.min(rarest, tally[a[end] as number] as number);
          end++;
        }
        below = Math.max(below, end + shift);
        if (end - start > length || rarest < rarity) {
          [at, to, length, rarity] = [start, start + shift, end - start, rarest];
        }
      }
    }
    for (let i = a0; i < a1; i++) tally[a[i] as number] = 0;

    if (!common) continue;
    if (rarity > RARE) {
      keepMost(
        a.subarray(a0, a1),
        b.subarray(b0, b1),
        changedA.subarray(a0, a1),
        changedB.subarray(b0, b1),
        tally,
      );
      continue;
    }
    changedA.fill(0, at, at + length);
    changedB.fill(0, to, to + length);
    regions.push({ a0, a1: at, b0, b1: to }, { a0: at + length, a1, b0: to + length, b1 });
  }
}

function groupsOf(changed: Uint8Array): Group[] {
  const groups: Group[] = [];
  let gap = 0;
  for (let start = 0; start < changed.length; start++, gap++) {
    const end = changed.indexOf(0, start);
    const size = (end < 0 ? changed.length : end) - start;
    if (size > 0) groups.push({ gap, size });
    start += size;
  }
  return groups;
}

/** The groups at their final places: the lowest one, or the lowest that faces a group of `others`. */
function settle(lines: Int32Array, groups: readonly Group[], others: readonly Group[]): Group[] {
  const kept = groups.reduce((rest, { size }) => rest - size, lines.length);
  // For each gap the last one down to it with a group of the other list.
  const facing = new Int32Array(kept + 1).fill(-1);
  for (const [n, { gap }] of others.entries()) facing.fill(gap, gap, others[n + 1]?.gap);

  const settled: Group[] = [];
  // Lines of the settled groups.
  let above = 0;
  for (let n = 0; n < groups.length; ) {
    let { gap, size } = groups[n++] as Group;
    // It can pass a kept line that is equal to the one a group's size away.
    const passes = (line: number): boolean => lines[above + line] === lines[above + line + size];
    let highest = gap;
    // All it touches on the way up joins it, then all on the way down: git's order, and it shows.
    for (let joined = true; joined; ) {
      joined = false;
      for (;;) {
        const last = settled.at(-1);
        while (gap > (last?.gap ?? 0) && passes(gap - 1)) gap--;
        if (!last || gap > last.gap) break;
        settled.pop();
        above -= last.size;
        size += last.size;
      }
      highest = gap;
      for (;;) {
        const next = groups[n];
        while (gap < (next?.gap ?? kept) && passes(gap)) gap++;
        if (!next || gap < next.gap) break;
        n++;
        size += next.size;
        joined = true;
      }
    }
    const faced = facing[gap] as number;
    settled.push({ gap: faced < highest ? gap : faced, size });
    above += size;
  }
  return settled;
}
