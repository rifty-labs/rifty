#!/usr/bin/env node
// Paired deltas of a `pair.mjs` run, by phase: per cycle, B's block median − A's block median (the two blocks of a
// cycle run back to back), then the median and range of those deltas over the cycles. A phase a step touches alone
// carries that step's claim (README §Own cost per exec).
//   node pair-deltas.mjs DIR        DIR = a pair's raw output (`--out`)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aggregate } from './analyze.mjs';
import { ROWS } from './rows.mjs';

const dir = process.argv[2];
const { cycles } = JSON.parse(readFileSync(join(dir, 'pair.json'), 'utf8'));
const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0
    ? Number.NaN
    : s.length % 2
      ? s[s.length >> 1]
      : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const METRICS = [
  ['e2e', (i) => i.e2e],
  ['top-level (w.boot)', (i) => i.phases['w.boot']],
  ['restoreLayered', (i) => i.phases['r.total']],
  ['template index', (i) => i.phases['r.index']],
  ['setUp', (i) => i.phases['g.setUp']],
  ['entry', (i) => i.phases['g.entry']],
  ['require', (i) => i.phases['g.require']],
  ['require: resolve', (i, lib) => i.roots?.[lib]?.resolve?.[0] ?? 0],
  ['require: read', (i, lib) => i.roots?.[lib]?.read?.[0] ?? 0],
];
const blocks = Array.from({ length: cycles }, (_, c) => ({
  A: aggregate(JSON.parse(readFileSync(join(dir, `A-${c}`, 'execs.json'), 'utf8'))),
  B: aggregate(JSON.parse(readFileSync(join(dir, `B-${c}`, 'execs.json'), 'utf8'))),
}));
const f = (x) => (Number.isNaN(x) ? '—' : Math.abs(x) < 10 ? x.toFixed(1) : x.toFixed(0));
console.log(
  `| row | metric | A median | B median | paired B − A: median [min–max] over ${cycles} cycles | n A / B |`,
);
console.log('|---|---|---:|---:|---:|---:|');
for (const { name, lib } of ROWS) {
  if (blocks[0].A[name] === undefined) continue;
  for (const [metric, of] of METRICS) {
    if (metric.startsWith('require') && !lib) continue;
    const warm = (b) => b[name].items.filter((i) => !i.cold).map((i) => of(i, lib));
    const deltas = blocks.map((b) => med(warm(b.B)) - med(warm(b.A)));
    const all = (k) => blocks.flatMap((b) => warm(b[k]));
    console.log(
      `| ${name} | ${metric} | ${f(med(all('A')))} | ${f(med(all('B')))} | ${f(med(deltas))} [${f(Math.min(...deltas))}–${f(Math.max(...deltas))}] | ${all('A').length} / ${all('B').length} |`,
    );
  }
}
