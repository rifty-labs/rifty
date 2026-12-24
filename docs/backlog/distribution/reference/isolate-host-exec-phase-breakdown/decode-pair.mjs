// decode-edge.mjs over two builds, processes alternating A B B A … in one hold (n per build and
// case): the four libraries alone, two four-library artifacts at once (the same tar in two gzip
// encodings: two decodes), and `--deep` (a 12 000-level chain) alone.
//   node decode-pair.mjs --a DIR --b DIR --artifact libs.tgz --also libs-2.tgz --deep deep.tgz [--n 10] [--max-load 20]
import { spawnSync } from 'node:child_process';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { stats } from './analyze.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const edge = fileURLToPath(new URL('./decode-edge.mjs', import.meta.url));
const builds = { A: arg('--a'), B: arg('--b') };
const n = Number(arg('--n', 10));
const maxLoad = Number(arg('--max-load', 20));
const cases = {
  libraries: ['--artifact', arg('--artifact')],
  'two at once': ['--artifact', arg('--artifact'), '--also', arg('--also')],
  deep: ['--artifact', arg('--deep')],
};
const out = {};
const loads = [];
for (const [name, args] of Object.entries(cases)) {
  out[name] = { A: [], B: [] };
  for (let c = 0; c < n; c++)
    for (const k of c % 2 === 0 ? ['A', 'B'] : ['B', 'A']) {
      while (loadavg()[0] > maxLoad) spawnSync('sleep', ['10']);
      loads.push(loadavg()[0]);
      const r = spawnSync(process.execPath, [edge, '--pkg', builds[k], ...args], {
        encoding: 'utf8',
      });
      if (r.status !== 0) throw new Error(`${name} ${k} ${c}: ${r.stderr}`);
      out[name][k].push(JSON.parse(r.stdout.trim().split('\n').at(-1)));
    }
}
const f = (s) => `${s.median.toFixed(0)} [${s.p10.toFixed(0)}–${s.p90.toFixed(0)}]`;
for (const [name, by] of Object.entries(out)) {
  console.log(`${name} (n ${n} per build)`);
  for (const k of ['A', 'B']) {
    const runs = by[k];
    const row = ['gap', 'wall', 'mainCpu', 'hwmBefore', 'hwm', 'again']
      .map((m) => `${m} ${f(stats(runs.map((r) => r[m])))}`)
      .join(' · ');
    console.log(`  ${k} ${builds[k]}: ${row}`);
  }
}
console.log(`load1 min/max ${Math.min(...loads).toFixed(1)}/${Math.max(...loads).toFixed(1)}`);
console.log(JSON.stringify(out));
