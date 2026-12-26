// Each variant block against the `main` blocks of the same seq/conc next to it (the nearest before and after, one hold):
//   node pairs.mjs <plan out dir>
// Δ mean call (all calls but the process's first), Δ median of the plain warm calls per row (the variant's own warm cost:
// CPU, allocator), Δ worker CPU per call; counts per 1000 as measured.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { block } from './analyze.mjs';

const out = process.argv[2];
const res = readdirSync(out)
  .filter((d) => existsSync(join(out, d, 'calls.json')))
  .sort()
  .map((d) => ({ name: d.split('-').slice(1, -2).join('-'), ...block(join(out, d)) }));
const f = (x) => (Number.isFinite(x) ? (Math.abs(x) < 10 ? x.toFixed(1) : x.toFixed(0)) : '—');
const sg = (x) => (Number.isFinite(x) ? (x > 0 ? '+' : '') + f(x) : '—');
const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
console.log(
  '| variant | vs main blocks | retire / wait / cold per 1000 (main) | retire frames / late spawns per 1000 (main) | Δ mean call ms | Δ warm median per row ms (pdf, xlsx, docx, pptx, runCode, empty) | worker CPU ms per call (main) | peak worker / pool MiB (main) | overlap ms |',
);
console.log('|---|---|---|---|---:|---|---|---|---:|');
for (const [i, r] of res.entries()) {
  if (r.name === 'main') continue;
  const near = (dir) => {
    for (let j = i + dir; j >= 0 && j < res.length; j += dir)
      if (res[j].name === 'main' && res[j].seq === r.seq && res[j].conc === r.conc) return res[j];
  };
  const mains = [near(-1), near(1)].filter(Boolean);
  if (mains.length === 0) continue;
  const m = (fn) => avg(mains.map(fn));
  const warm = (x, row) => x.classes?.[row]?.plain?.median ?? x.e2e[row]?.median;
  const rows = ['pdf', 'xlsx', 'docx', 'pptx', 'runCode', 'empty'];
  const pc = (x) => x.per1000;
  console.log(
    `| ${r.name} c${r.conc} | ${mains.map((x) => x.dir.split('/').pop().slice(0, 2)).join(', ')} | ${f(pc(r).retires)} / ${f(pc(r).waits)} / ${f(pc(r).colds)} (${f(m((x) => pc(x).retires))} / ${f(m((x) => pc(x).waits))} / ${f(m((x) => pc(x).colds))}) | ${f((1000 * r.retireFrames) / r.n)} / ${f((1000 * r.lateSpawns) / r.n)} (${f(m((x) => (1000 * x.retireFrames) / x.n))} / ${f(m((x) => (1000 * x.lateSpawns) / x.n))}) | ${sg(r.meanCall - m((x) => x.meanCall))} | ${rows.map((row) => sg(warm(r, row) - m((x) => warm(x, row)))).join(', ')} | ${f(r.cpuMsPerCall)} (${f(m((x) => x.cpuMsPerCall))}) | ${f(r.peakWorker)} / ${f(r.peakTotal)} (${f(m((x) => x.peakWorker))} / ${f(m((x) => x.peakTotal))}) | ${f(r.overlapMs)} |`,
  );
}
