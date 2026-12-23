/**
 * Pure half of boot pairs (`no-coi-build/README.md` §"Not slower"): the plan, fixed before the first
 * pair, and the reading of a series.
 */
import { median } from './aggregate.mjs';

export const PLAN = Object.freeze({
  limit: 1.05,
  /** Quiet pairs at which a verdict is read; nowhere between. */
  checkpoints: [10, 15, 20, 25],
  /** Pairs taken, quiet or not, after which the series stops. */
  maxPairs: 25,
  runsPerSide: 5,
  /** load1 before and after a pair. */
  quietLoad: 4,
  /** Before a pair: wait up to `waitMs` for load1 at or under it. Pacing, not selection. */
  startLoad: 3.5,
  waitMs: 300_000,
});

/** Run order inside a pair, `runsPerSide` times; base2 is the base tree again: the control. */
export const SIDES = ['base', 'head', 'base2'];

export const isQuiet = ({ loadBefore, loadAfter }) =>
  loadBefore <= PLAN.quietLoad && loadAfter <= PLAN.quietLoad;

/** `[q1, median, q3]`, linear between order statistics. */
export function quartiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return [0.25, 0.5, 0.75].map((p) => {
    const at = (sorted.length - 1) * p;
    const low = Math.floor(at);
    return sorted[low] + (sorted[Math.ceil(at)] - sorted[low]) * (at - low);
  });
}

export function verdictOf([, middle, q3]) {
  if (middle > PLAN.limit) return 'fail';
  // A median at or under the limit puts q1 there too: q3 above it = quartiles on both sides.
  return q3 > PLAN.limit ? 'more pairs' : 'not slower';
}

/** A pair's runs per side → each side's value: the median of its runs. */
export const valuesOf = (runs) =>
  Object.fromEntries(SIDES.map((side) => [side, median(runs[side])]));

/**
 * `pairs` taken so far (`{ loadBefore, loadAfter, base, head, base2 }`), the sides' dist hashes
 * `{ before, after }` → readings at the checkpoints, whether the series stops, its verdict:
 * 'fail' | 'not slower' | 'undecided' (stopped at the cap) | 'void' once `after` is taken;
 * 'more pairs' before (running, or a series that ended without its `after` hashes).
 */
export function readSeries(pairs, hashes) {
  const readings = [];
  const quiet = [];
  for (const [index, pair] of pairs.entries()) {
    if (!isQuiet(pair)) continue;
    quiet.push(pair);
    if (!PLAN.checkpoints.includes(quiet.length)) continue;
    const ratios = (side) => quartiles(quiet.map((one) => one[side] / one.base));
    const head = ratios('head');
    const verdict = verdictOf(head);
    readings.push({
      quietPairs: quiet.length,
      pairsTaken: index + 1,
      head,
      control: ratios('base2'),
      verdict,
    });
    if (verdict !== 'more pairs') break; // the first reading that decides is the verdict
  }
  const decided = readings.at(-1)?.verdict ?? 'more pairs';
  const stop = decided !== 'more pairs' || pairs.length >= PLAN.maxPairs;
  if (hashes.after === undefined) return { readings, stop, verdict: 'more pairs' };
  if (JSON.stringify(hashes.after) !== JSON.stringify(hashes.before))
    return { readings, stop, verdict: 'void' };
  return { readings, stop, verdict: decided === 'more pairs' ? 'undecided' : decided };
}

const table = (header, rows) =>
  [header, header.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
const ms = (value) => value.toFixed(1);
const three = (values) => values.map((value) => value.toFixed(3)).join(' / ');

/** A record → its pairs, readings and verdict. */
export function renderPairs({ storage, trees, hashes, pairs, readings, verdict }) {
  const sides = Object.entries(trees).map(
    ([side, { gitSha, dirty }]) =>
      `${side} ${gitSha.slice(0, 9)}${dirty ? ' + local changes' : ''}, dist ${hashes.before[side]}${
        hashes.after === undefined ? '' : ` → ${hashes.after[side]}`
      }`,
  );
  return [
    `boot pairs · ${storage} · ${sides.join(' · ')}`,
    '',
    table(
      [
        'pair',
        'load1 before → after',
        'quiet',
        'base ms',
        'head ms',
        'base2 ms',
        'head/base',
        'base2/base',
      ],
      pairs.map((pair, index) => [
        index + 1,
        `${pair.loadBefore.toFixed(2)} → ${pair.loadAfter.toFixed(2)}`,
        isQuiet(pair) ? 'yes' : 'no',
        ms(pair.base),
        ms(pair.head),
        ms(pair.base2),
        (pair.head / pair.base).toFixed(3),
        (pair.base2 / pair.base).toFixed(3),
      ]),
    ),
    '',
    table(
      ['quiet pairs', 'taken', 'head/base q1 / med / q3', 'base2/base q1 / med / q3', 'reading'],
      readings.map(({ quietPairs, pairsTaken, head, control, verdict: reading }) => [
        quietPairs,
        pairsTaken,
        three(head),
        three(control),
        reading,
      ]),
    ),
    '',
    `verdict: ${verdict}`,
  ].join('\n');
}
