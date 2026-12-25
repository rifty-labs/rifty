import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// LPT shard plan over test units (`[project] › file`, see test-ids-reporter.mjs).
// Durations only balance; they never decide membership: every listed unit lands in exactly
// one shard. A unit with no recorded duration weighs the mean of the recorded ones.

/** A vitest unit: `[project] › path relative to cwd` (posix). */
export function vitestUnit(cwd, file, project) {
  return `[${project}] › ${relative(cwd, file).split(sep).join('/')}`;
}

/** Sorted distinct units, in a deterministic order. */
export function unitsOf(tests) {
  return [...new Set(tests.map((t) => t.unit))].sort();
}

/**
 * Planning weight per unit: its recorded seconds, else the mean of the lane's recorded ones
 * (1 with none recorded).
 * @param {string[]} units
 * @param {Record<string, number>} durations seconds per unit
 */
export function unitWeights(units, durations) {
  const recorded = (u) => typeof durations[u] === 'number' && durations[u] > 0;
  const known = units.filter(recorded).map((u) => durations[u]);
  const fallback = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  return { fallback, weight: (u) => (recorded(u) ? durations[u] : fallback), recorded };
}

/**
 * @param {string[]} units
 * @param {Record<string, number>} durations seconds per unit
 * @param {number} total
 * @returns {string[][]} units per shard, index 0 = shard 1
 */
export function planShards(units, durations, total) {
  if (!Number.isInteger(total) || total < 1) throw new Error(`shard total must be ≥ 1: ${total}`);
  const { weight } = unitWeights(units, durations);
  const ordered = [...new Set(units)].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1));
  const shards = Array.from({ length: total }, () => ({ load: 0, units: [] }));
  for (const unit of ordered) {
    let min = shards[0];
    for (const shard of shards) if (shard.load < min.load) min = shard;
    min.load += weight(unit);
    min.units.push(unit);
  }
  return shards.map((s) => s.units.sort());
}

/**
 * The plan step's printout of one shard: its planned seconds, and a notice (never red) per unit of
 * it planned at the fallback weight, naming that weight.
 * @param {string} lane @param {string} spec `<i>/<N>`
 * @param {string[]} units the lane's units @param {string[]} mine this shard's
 * @param {Record<string, number>} durations
 */
export function planNotes(lane, spec, units, mine, durations) {
  const { fallback, weight, recorded } = unitWeights(units, durations);
  const planned = mine.reduce((s, u) => s + weight(u), 0);
  const value = `${fallback.toFixed(1)} s`;
  return {
    planned: `${planned.toFixed(0)} s planned`,
    notices: mine
      .filter((u) => !recorded(u))
      .map(
        (u) =>
          `::notice title=no recorded duration::${lane} ${spec}: ${u} planned at ${value}, the mean of the lane's recorded units (tools/ci/test-durations.json)`,
      ),
  };
}

/** Seconds per unit from one run's test attempts (summed, retries included). */
export function unitDurations(tests) {
  const out = {};
  for (const t of tests) out[t.unit] = (out[t.unit] ?? 0) + (t.end - t.start) / 1000;
  return out;
}

/**
 * Replace each lane's recorded durations with the median over runs (CI artifacts `test-ids-*`,
 * one downloaded dir per run) of each unit the runs ran. Lanes absent from the runs keep theirs.
 * usage: shard-plan.mjs record <run dir>...
 * @param {Record<string, Record<string, number>>} recorded
 * @param {{ lane: string, durations: Record<string, number> }[][]} runs reports per run
 */
export function recordDurations(recorded, runs) {
  /** @type {Map<string, Map<string, number[]>>} lane → unit → seconds per run */
  const lanes = new Map();
  for (const reports of runs) {
    const run = new Map();
    for (const r of reports) run.set(r.lane, { ...run.get(r.lane), ...r.durations });
    for (const [lane, durations] of run) {
      const units = lanes.get(lane) ?? new Map();
      lanes.set(lane, units);
      for (const [unit, s] of Object.entries(durations))
        units.set(unit, [...(units.get(unit) ?? []), s]);
    }
  }
  const median = (xs) => {
    const v = [...xs].sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  };
  const next = { ...recorded };
  for (const [lane, units] of lanes) {
    next[lane] = Object.fromEntries(
      [...units]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([unit, xs]) => [unit, Math.round(median(xs) * 10) / 10]),
    );
  }
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function main() {
  const [command, ...dirs] = process.argv.slice(2);
  if (command !== 'record' || dirs.length === 0)
    throw new Error('usage: shard-plan.mjs record <run dir>...');
  const file = fileURLToPath(new URL('./test-durations.json', import.meta.url));
  const runs = dirs.map((dir) =>
    readdirSync(dir, { recursive: true })
      .filter((f) => /(?:^|\/)[^/]+-\d+\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')))
      .filter((r) => r.lane && r.durations),
  );
  const next = recordDurations(JSON.parse(readFileSync(file, 'utf8')), runs);
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
