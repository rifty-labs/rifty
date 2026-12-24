// edge.mjs over two builds, processes alternating A B B A … in one hold (n per build).
//   node edge-pair.mjs --a DIR --b DIR --artifact template.tar.gz [--n 30] [--max-load 20]
import { spawnSync } from 'node:child_process';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { stats } from './analyze.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const edge = fileURLToPath(new URL('./edge.mjs', import.meta.url));
const builds = { A: arg('--a'), B: arg('--b') };
const n = Number(arg('--n', 30));
const maxLoad = Number(arg('--max-load', 20));
const out = { A: [], B: [] };
const loads = [];
for (let c = 0; c < n; c++)
  for (const k of c % 2 === 0 ? ['A', 'B'] : ['B', 'A']) {
    while (loadavg()[0] > maxLoad) spawnSync('sleep', ['10']);
    loads.push(loadavg()[0]);
    const r = spawnSync(
      process.execPath,
      [edge, '--pkg', builds[k], '--artifact', arg('--artifact')],
      {
        encoding: 'utf8',
      },
    );
    if (r.status !== 0) throw new Error(`${k} ${c}: ${r.stderr}`);
    out[k].push(JSON.parse(r.stdout.trim().split('\n').at(-1)));
  }
const f = (s) => `${s.median.toFixed(0)} [${s.p10.toFixed(0)}–${s.p90.toFixed(0)}] n ${s.n}`;
for (const k of ['A', 'B']) {
  const runs = out[k];
  console.log(`${k} ${builds[k]}`);
  console.log(`  registerTemplate: ${f(stats(runs.map((r) => r.register)))}`);
  console.log(`  first exec (pdf, fresh worker): ${f(stats(runs.map((r) => r.firstExec)))}`);
  console.log(`  4 at once, wall: ${f(stats(runs.flatMap((r) => r.four.map((x) => x.wall))))}`);
  ['pdf', 'xlsx', 'docx', 'pptx'].forEach((name, i) =>
    console.log(
      `  4 at once, ${name}: ${f(stats(runs.flatMap((r) => r.four.map((x) => x.each[i]))))}`,
    ),
  );
}
console.log(`load1 min/max ${Math.min(...loads).toFixed(1)}/${Math.max(...loads).toFixed(1)}`);
console.log(JSON.stringify(out));
