// The allocator settings' own cost, no retirement on either side (line away): `node warm.mjs <plan out dir> [base]`.
// Blocks of the same seq/conc alternate ABCD DCBA; per cycle (one block of each), each variant's warm median per row,
// its mean call and its worker CPU per call minus the base's of that cycle; the median of those paired deltas [min–max].
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { block } from './analyze.mjs';

const out = process.argv[2];
const base = process.argv[3] ?? 'away';
const all = readdirSync(out)
  .filter((d) => existsSync(join(out, d, 'calls.json')) && d.endsWith('-rotation-c1'))
  .sort()
  .map((d) => ({ name: d.split('-').slice(1, -2).join('-'), ...block(join(out, d)) }))
  .filter((r) => r.n <= 200);
const names = [...new Set(all.map((r) => r.name))];
const cycles = [];
for (let i = 0; i + names.length <= all.length; i += names.length)
  cycles.push(all.slice(i, i + names.length));
const rows = ['pdf', 'xlsx', 'docx', 'pptx', 'runCode', 'empty'];
const med = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const f = (x) => (x > 0 ? '+' : '') + (Math.abs(x) < 10 ? x.toFixed(1) : x.toFixed(0));
const cell = (xs) => `${f(med(xs))} [${f(Math.min(...xs))}…${f(Math.max(...xs))}]`;
console.log(
  `| vs ${base}, ${cycles.length} cycles | ${rows.join(' | ')} | mean call | worker CPU per call | own at judgement, last block |`,
);
console.log(`|---|${rows.map(() => '---:').join('|')}|---:|---:|---:|`);
for (const name of names) {
  if (name === base) continue;
  const d = (fn) =>
    cycles.map((c) => fn(c.find((r) => r.name === name)) - fn(c.find((r) => r.name === base)));
  const last = cycles.at(-1).find((r) => r.name === name);
  console.log(
    `| ${name} | ${rows.map((row) => cell(d((r) => r.classes[row]?.plain?.median ?? Number.NaN))).join(' | ')} | ${cell(d((r) => r.meanCall))} | ${cell(d((r) => r.cpuMsPerCall))} | ${last.judgeOwn.median.toFixed(0)} |`,
  );
}
const b = cycles.map((c) => c.find((r) => r.name === base));
console.log(
  `${base}: mean call ${b.map((r) => r.meanCall.toFixed(0)).join(' ')} ms; worker CPU per call ${b.map((r) => r.cpuMsPerCall.toFixed(0)).join(' ')} ms; n ${b[0].n} calls a block`,
);
