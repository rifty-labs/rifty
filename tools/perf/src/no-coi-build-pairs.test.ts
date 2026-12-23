import { describe, expect, it } from 'vitest';
import { PLAN, quartiles, readSeries, renderPairs, valuesOf } from './no-coi-build-pairs.mjs';

const HASHES = { before: { base: 'a', head: 'b' } };
const ended = (after: Record<string, string>) => ({ ...HASHES, after });
/** After the last pair, both sides' dist unchanged. */
const SAME = ended(HASHES.before);
/** A quiet pair whose head/base is `ratio` and base2/base `control`. */
const pair = (ratio: number, control = 1, loadBefore = 1, loadAfter = 1) => ({
  loadBefore,
  loadAfter,
  base: 100,
  head: 100 * ratio,
  base2: 100 * control,
});
const times = (count: number, ratio: number) => Array.from({ length: count }, () => pair(ratio));

describe('boot pairs reading', () => {
  it('a side is the median of its runs', () => {
    expect(PLAN.runsPerSide).toBe(5);
    expect(
      valuesOf({ base: [9, 1, 5, 3, 7], head: [2, 2, 2, 2, 100], base2: [1, 2, 3, 4, 5] }),
    ).toEqual({ base: 5, head: 2, base2: 3 });
  });

  it('quartiles lie between order statistics', () => {
    expect(quartiles([4, 1, 3, 2, 5])).toEqual([2, 3, 4]);
    expect(quartiles([1, 2, 3, 4])).toEqual([1.75, 2.5, 3.25]);
  });

  it('reads the three verdicts at 10 quiet pairs, control beside head', () => {
    const fail = readSeries([...times(5, 1.04), ...times(5, 1.07)], SAME);
    expect(fail.readings[0]).toMatchObject({ quietPairs: 10, pairsTaken: 10, verdict: 'fail' });
    expect(fail.readings[0].head[1]).toBeCloseTo(1.055);
    expect(fail).toMatchObject({ stop: true, verdict: 'fail' });

    const more = readSeries([...times(6, 1.0), ...times(4, 1.1)], HASHES);
    expect(more.readings[0].head[1]).toBeCloseTo(1.0);
    expect(more.readings[0].head[2]).toBeCloseTo(1.1);
    expect(more).toMatchObject({ stop: false, verdict: 'more pairs' });

    const fine = readSeries(
      Array.from({ length: 10 }, (_, i) => pair(1.05, 0.9 + i / 100)),
      SAME,
    );
    expect(fine).toMatchObject({ stop: true, verdict: 'not slower' });
    expect(fine.readings[0].head).toEqual([1.05, 1.05, 1.05]); // at the limit is not above it
    expect(fine.readings[0].control.map((q) => q.toFixed(4))).toEqual([
      '0.9225',
      '0.9450',
      '0.9675',
    ]);
  });

  it('reads nothing before 10 quiet pairs', () => {
    expect(readSeries(times(9, 1.2), HASHES)).toEqual({
      readings: [],
      stop: false,
      verdict: 'more pairs',
    });
  });

  it('does not read a favourable series between checkpoints', () => {
    const undecided = [...times(7, 1.0), ...times(3, 1.1)];
    // From 13 quiet pairs on head/base q3 would be 1.0: nobody looks before 15.
    for (const taken of [11, 12, 13, 14]) {
      const series = readSeries([...undecided, ...times(taken - 10, 1.0)], HASHES);
      expect(series.readings.map(({ verdict }) => verdict)).toEqual(['more pairs']);
      expect(series).toMatchObject({ stop: false, verdict: 'more pairs' });
    }
    const at15 = readSeries([...undecided, ...times(5, 1.0)], SAME);
    expect(at15.readings.map(({ quietPairs, verdict }) => [quietPairs, verdict])).toEqual([
      [10, 'more pairs'],
      [15, 'not slower'],
    ]);
    expect(at15).toMatchObject({ stop: true, verdict: 'not slower' });
  });

  it('the first deciding reading is the verdict: later pairs are not read', () => {
    const series = readSeries([...times(10, 1.0), ...times(10, 1.2)], SAME);
    expect(series.readings).toHaveLength(1);
    expect(series.verdict).toBe('not slower');
  });

  it('stops at 25 taken: still asking for pairs there is no verdict', () => {
    // Median 1.0, q3 1.1 at every checkpoint.
    const block = [...times(3, 1.0), ...times(2, 1.1)];
    const series = readSeries([block, block, block, block, block].flat(), SAME);
    expect(series.readings.map(({ quietPairs, verdict }) => [quietPairs, verdict])).toEqual([
      [10, 'more pairs'],
      [15, 'more pairs'],
      [20, 'more pairs'],
      [25, 'more pairs'],
    ]);
    expect(series).toMatchObject({ stop: true, verdict: 'undecided' });

    // Pairs not quiet count toward the cap, not toward a checkpoint.
    const loud = Array.from({ length: 13 }, () => pair(1.0, 1, 5, 1));
    expect(readSeries([...block, ...block, ...loud], HASHES)).toMatchObject({ stop: false });
    const capped = readSeries([...block, ...block, ...loud, ...times(2, 1.0)], SAME);
    expect(capped.readings.map(({ quietPairs }) => quietPairs)).toEqual([10]);
    expect(capped).toMatchObject({ stop: true, verdict: 'undecided' });
  });

  it('a pair not quiet before or after is kept but not counted', () => {
    // Counted, these 6 would put q3 at 2.
    const loud = [1, 2, 3].flatMap(() => [pair(2, 1, 4.01, 1), pair(2, 1, 1, 4.01)]);
    const series = readSeries([...times(5, 1.0), ...loud, ...times(5, 1.0)], HASHES);
    expect(series.readings[0]).toMatchObject({ quietPairs: 10, pairsTaken: 16 });
    expect(series.readings[0].head).toEqual([1, 1, 1]);
    // load1 at 4 is quiet.
    expect(
      readSeries(
        times(10, 1.0).map((one) => ({ ...one, loadBefore: 4, loadAfter: 4 })),
        HASHES,
      ).readings,
    ).toHaveLength(1);
  });

  it('no verdict before the dist is hashed after the last pair', () => {
    expect(readSeries(times(10, 1.0), HASHES)).toMatchObject({ stop: true, verdict: 'more pairs' });
    expect(readSeries(times(10, 1.2), HASHES)).toMatchObject({ stop: true, verdict: 'more pairs' });
  });

  it('a series whose dist hashes differ after the last pair is void', () => {
    const pairs = times(10, 1.0);
    expect(readSeries(pairs, ended({ base: 'a', head: 'b' })).verdict).toBe('not slower');
    expect(readSeries(pairs, ended({ base: 'a', head: 'c' })).verdict).toBe('void');
    expect(readSeries(times(10, 1.2), ended({ base: 'x', head: 'b' })).verdict).toBe('void');
  });

  it('renders pairs with loads, and head beside control', () => {
    const pairs = times(10, 1.0);
    const text = renderPairs({
      storage: 'memory',
      trees: {
        base: { gitSha: '0123456789ab', dirty: false },
        head: { gitSha: 'fedcba987654', dirty: true },
      },
      hashes: ended({ base: 'a', head: 'b' }),
      pairs,
      ...readSeries(pairs, ended({ base: 'a', head: 'b' })),
    });
    expect(text).toContain(
      'base 012345678, dist a → a · head fedcba987 + local changes, dist b → b',
    );
    expect(text).toContain('| 1 | 1.00 → 1.00 | yes | 100.0 | 100.0 | 100.0 | 1.000 | 1.000 |');
    expect(text).toContain(
      '| 10 | 10 | 1.000 / 1.000 / 1.000 | 1.000 / 1.000 / 1.000 | not slower |',
    );
    expect(text).toMatch(/verdict: not slower$/u);
  });
});
