#!/usr/bin/env node
// Two builds of the package, paired in one hold: consumer runs alternate A, B, A, B, … (each
// `--rounds` rounds of every row), so both see the same machine. A build dir holds `dist/` (built)
// with `node_modules` and `tests` linked to packages/isolate-host's.
//   node pair.mjs --a DIR --b DIR --artifact template.tar.gz [--level light] [--rounds 5]
//                 [--cycles 6] [--rows a,b] [--max-load 20] [--out DIR]
//   node pair.mjs --from DIR      the table again from a pair's raw output (no run)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregate, stats } from './analyze.mjs';
import { ROWS } from './rows.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const here = fileURLToPath(new URL('.', import.meta.url));
const builds = { A: arg('--a'), B: arg('--b') };
const level = arg('--level', 'light');
const rounds = Number(arg('--rounds', 5));
const cycles = Number(arg('--cycles', 6));
const rowNames = arg('--rows', ROWS.map((r) => r.name).join(',')).split(',');
const artifact = arg('--artifact');
const maxLoad = Number(arg('--max-load', 20));
const from = arg('--from');
const out = from ?? arg('--out', join(tmpdir(), `exec-phase-pair-${Date.now()}`));
mkdirSync(out, { recursive: true });

const waitLoad = () => {
  const t0 = Date.now();
  while (loadavg()[0] > maxLoad) {
    if (Date.now() - t0 > 15 * 60_000)
      throw new Error(`load ${loadavg()[0]} > ${maxLoad} for 15 min`);
    spawnSync('sleep', ['10']);
  }
  return loadavg()[0];
};

const runs = { A: [], B: [] };
const prior = from && JSON.parse(readFileSync(join(from, 'pair.json'), 'utf8'));
const loads = prior ? prior.loads : [];
const pairCycles = prior ? prior.cycles : cycles;
for (let c = 0; c < pairCycles; c++) {
  for (const k of c % 2 === 0 ? ['A', 'B'] : ['B', 'A']) {
    const dir = join(out, `${k}-${c}`);
    if (prior) {
      runs[k].push(JSON.parse(readFileSync(join(dir, 'execs.json'), 'utf8')));
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const load = waitLoad();
    loads.push(load);
    process.stderr.write(`${k} cycle ${c + 1}/${cycles}, load ${load.toFixed(1)}\n`);
    const r = spawnSync(
      process.execPath,
      [
        join(here, 'consumer.mjs'),
        '--pkg',
        builds[k],
        '--out',
        dir,
        '--level',
        level,
        '--n',
        String(rounds),
        '--warm',
        '1',
        '--artifact',
        artifact,
        '--rows',
        rowNames.join(','),
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    if (r.status !== 0) throw new Error(`consumer ${k} cycle ${c} failed`);
    runs[k].push(JSON.parse(readFileSync(join(dir, 'execs.json'), 'utf8')));
  }
}
const result = prior ? { ...prior, rows: {} } : { level, rounds, cycles, builds, loads, rows: {} };
for (const name of rowNames) {
  const row = {};
  const lib = ROWS.find((r) => r.name === name).lib;
  for (const k of ['A', 'B']) {
    const items = runs[k].flatMap((run) => aggregate(run)[name].items).filter((i) => !i.cold);
    const cat = (...cs) =>
      stats(items.map((i) => cs.reduce((a, c) => a + (i.roots?.[lib]?.[c]?.[0] ?? 0), 0))).median;
    const total = (i) =>
      Object.entries(i.roots?.[lib] ?? {})
        .filter(([c]) => !c.startsWith('fs.'))
        .reduce((a, [, x]) => a + x[0], 0);
    row[k] = {
      e2e: stats(items.map((i) => i.e2e)),
      run: stats(items.map((i) => i.phases['g.total'])),
      runCpu: stats(items.map((i) => i.isolateCpu.run)),
      ...(lib && result.level !== 'shim'
        ? {
            require: stats(items.map(total)).median,
            acornImport: cat('acornImport'),
            acornFn: cat('acornFn'),
            // The loader's source analysis: what a packed record replaces, and its read.
            analysis: cat('detect', 'helperNames', 'acornImport', 'acornFn', 'record'),
            v8check: cat('v8check'),
          }
        : {}),
    };
  }
  result.rows[name] = row;
}
// The template build: `registerTemplate` in each consumer process (codec load included).
result.register = Object.fromEntries(
  ['A', 'B'].map((k) => [k, stats(runs[k].map((r) => r.register ?? Number.NaN))]),
);
writeFileSync(join(out, 'pair.json'), JSON.stringify(result, null, 1));
const f = (x) => (x === undefined ? '—' : x < 10 ? x.toFixed(1) : x.toFixed(0));
console.log(
  '| row | e2e A | e2e B | B − A | require A | B | B − A | source analysis A | B | v8check A | B | runFile CPU A | B |',
);
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
const d = (a, b) => (a === undefined || b === undefined ? '—' : f(b - a));
for (const [name, { A, B }] of Object.entries(result.rows))
  console.log(
    `| ${name} | ${f(A.e2e.median)} [${f(A.e2e.p10)}–${f(A.e2e.p90)}] | ${f(B.e2e.median)} [${f(B.e2e.p10)}–${f(B.e2e.p90)}] | ${f(B.e2e.median - A.e2e.median)} | ${f(A.require)} | ${f(B.require)} | ${d(A.require, B.require)} | ${f(A.analysis)} | ${f(B.analysis)} | ${f(A.v8check)} | ${f(B.v8check)} | ${f(A.runCpu.median)} | ${f(B.runCpu.median)} |`,
  );
const { register } = result;
console.log(
  `template build (registerTemplate, ms, median [p10–p90] of ${register.A.n} / ${register.B.n} processes): A ${f(register.A.median)} [${f(register.A.p10)}–${f(register.A.p90)}], B ${f(register.B.median)} [${f(register.B.p10)}–${f(register.B.p90)}]`,
);
console.log(
  `n per build per row: ${result.rows[rowNames[0]].A.e2e.n} / ${result.rows[rowNames[0]].B.e2e.n} (warm); load1 at block starts ${loads.map((l) => l.toFixed(1)).join(' ')}`,
);
console.error(`raw: ${out}`);
