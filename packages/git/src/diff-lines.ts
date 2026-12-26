/** Which lines changed between two files, as git sees it. */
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

/** `by`: `git merge` holds on to rare lines (its histogram diff), `git diff` keeps the most lines. */
export function diffLines(
  before: readonly string[],
  after: readonly string[],
  by: 'rare' | 'most',
): Change[] {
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
  const tally = new Int32Array(numbers.size);
  if (by === 'rare') keepRare(a, b, changedA, changedB, numbers.size);
  else keepMost(a, b, changedA, changedB, tally);
  let [keptA, keptB] = [keptIn(changedA), keptIn(changedB)];
  const again = by === 'rare' ? tally : undefined;
  [keptA, keptB] = settle(a, b, keptA, keptB, again);
  [keptB, keptA] = settle(b, a, keptB, keptA, again);

  const changes: Change[] = [];
  let [at, to] = [0, 0];
  for (const [gap, endA] of keptA.entries()) {
    const endB = keptB[gap] as number;
    if (endA > at || endB > to) changes.push({ at, to, before: endA - at, after: endB - to });
    [at, to] = [endA + 1, endB + 1];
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

/** The kept lines and, after them, the end of the list. */
function keptIn(changed: Uint8Array): number[] {
  const kept: number[] = [];
  for (let line = 0; line <= changed.length; line++) if (!changed[line]) kept.push(line);
  return kept;
}

function groupsOf(kept: readonly number[]): Group[] {
  const groups: Group[] = [];
  for (const [gap, line] of kept.entries()) {
    const size = line - (kept[gap - 1] ?? -1) - 1;
    if (size > 0) groups.push({ gap, size });
  }
  return groups;
}

/**
 * The groups at their final places: the lowest one, or the lowest that faces a group of the other
 * list. Given a `tally`, two that came to face each other are compared again, as a merge does.
 * Answers the kept lines of both lists.
 */
function settle(
  lines: Int32Array,
  others: Int32Array,
  kept: readonly number[],
  keptOthers: readonly number[],
  tally?: Int32Array,
): [number[], number[]] {
  const groups = groupsOf(kept);
  // The kept lines of the other list down to the last that were new; below them `keptOthers` holds.
  const theirs: number[] = [];
  const settled: Group[] = [];
  // Lines of the settled groups, and lines kept that were not when it began.
  let [above, fresh] = [0, 0];
  const line = (gap: number): number =>
    (gap < theirs.length ? theirs[gap] : keptOthers[gap - fresh]) ?? -1;
  const fill = (gap: number): void => {
    while (theirs.length < gap) theirs.push(line(theirs.length));
  };
  for (let n = 0; n < groups.length; ) {
    const { gap: began, size: had } = groups[n++] as Group;
    let [gap, size] = [began + fresh, had];
    // It can pass a kept line that is equal to the one a group's size away.
    const passes = (line: number): boolean => lines[above + line] === lines[above + line + size];
    let place = gap;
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
      let faced = -1;
      for (;;) {
        const next = groups[n];
        const end = (next?.gap ?? keptOthers.length - 1) + fresh;
        for (; ; gap++) {
          if (line(gap) > line(gap - 1) + 1) faced = gap;
          if (gap === end || !passes(gap)) break;
        }
        if (!next || gap < end) break;
        n++;
        size += next.size;
        joined = true;
      }
      place = faced < 0 ? gap : faced;
    }

    let pieces: readonly Group[] = [{ gap: 0, size }];
    const [start, first, end] = [above + place, line(place - 1) + 1, line(place)];
    if (tally && end > first && (place !== began + fresh || size !== had)) {
      const mine = new Uint8Array(size).fill(1);
      const other = new Uint8Array(end - first).fill(1);
      keepMost(
        lines.subarray(start, start + size),
        others.subarray(first, end),
        mine,
        other,
        tally,
      );
      const again = keptIn(other).slice(0, -1);
      if (again.length > 0) {
        pieces = groupsOf(keptIn(mine));
        fill(place);
        const below = theirs.splice(place);
        for (const kept of again) theirs.push(first + kept);
        for (const kept of below) theirs.push(kept);
        fresh += again.length;
        above -= again.length;
      }
    }
    for (const piece of pieces) settled.push({ gap: place + piece.gap, size: piece.size });
    above += size;
  }

  fill(keptOthers.length + fresh);
  const own: number[] = [];
  let at = 0;
  for (const { gap, size } of settled) {
    while (own.length < gap) own.push(at++);
    at += size;
  }
  while (at <= lines.length) own.push(at++);
  return [own, theirs];
}
