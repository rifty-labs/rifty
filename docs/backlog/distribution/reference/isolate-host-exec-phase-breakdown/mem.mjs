// Memory rows of one build, public API only: `runCode` / sandbox `exec` floor (least `memoryLimitMb` from 8 at which
// 10 of 10 runs print `1`), the guest's `process.memoryUsage().heapUsed` after set-up (median; plain and over the
// template), the least `memoryLimitMb` over the template for an empty file / pdf / xlsx generator.
//   node mem.mjs BUILD ARTIFACT GENERATORS_DIR    (BUILD: a dir with the package's built `dist/`; ABBA over two builds)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const [build, artifactPath, gens] = process.argv.slice(2);
const { runCode, createSandbox, registerTemplate } = await import(join(build, 'dist/index.js'));
const RUNS = 10;
const ok1 = (r) => r.stdout === '1\n' && r.exitCode === 0;
async function floor(run) {
  for (let mb = 8; mb <= 32; mb++) {
    let ran = 0;
    for (let i = 0; i < RUNS; i++) if (await run(mb)) ran++;
    if (ran === RUNS) return mb;
  }
  return Number.NaN;
}
const med = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const HEAP = 'console.log(process.memoryUsage().heapUsed)';
const out = {};
out.runCodeFloor = await floor(async (mb) =>
  ok1(await runCode('console.log(1)', { memoryLimitMb: mb })),
);
const sb = await createSandbox();
await sb.writeFile('a.js', 'console.log(1)');
out.execFloor = await floor(async (mb) => ok1(await sb.exec('a.js', { memoryLimitMb: mb })));
await sb.writeFile('h.js', HEAP);
const hr = [];
const he = [];
for (let i = 0; i < 15; i++) {
  hr.push(Number((await runCode(HEAP)).stdout));
  he.push(Number((await sb.exec('h.js')).stdout));
}
out.heapRunCode = med(hr);
out.heapExec = med(he);
await sb.destroy();
const template = await registerTemplate(readFileSync(artifactPath));
const tb = await createSandbox({ template });
await tb.writeFile('/workspace/h.js', HEAP);
const ht = [];
for (let i = 0; i < 9; i++) ht.push(Number((await tb.exec('h.js')).stdout));
out.heapExecTemplate = med(ht);
const okT = (r) => r.exitCode === 0 && r.stateRefused === undefined && r.termination === undefined;
// Bisection (1 MiB) between a failing 64 and a checked passing 320, then confirmed: CONFIRM runs at the result must all
// pass (else it moves up), and the passes at one below are reported — a limit admits by GC timing, both ways.
const CONFIRM = 5;
const passes = async (file, args, mb, n) => {
  let ok = 0;
  for (let i = 0; i < n; i++) if (okT(await tb.exec(file, { args, memoryLimitMb: mb }))) ok++;
  return ok;
};
async function least(file, args) {
  let lo = 64;
  let hi = 320;
  if ((await passes(file, args, hi, 1)) !== 1) return { least: Number.NaN, note: 'fails at 320' };
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (okT(await tb.exec(file, { args, memoryLimitMb: mid }))) hi = mid;
    else lo = mid;
  }
  let at = hi;
  while ((await passes(file, args, at, CONFIRM)) !== CONFIRM) at++;
  return {
    bisected: hi,
    least: at,
    below: `${await passes(file, args, at - 1, CONFIRM)}/${CONFIRM} at ${at - 1}`,
  };
}
await tb.writeFile('/workspace/empty.js', '');
out.leastEmpty = await least('empty.js', []);
for (const k of ['pdf', 'xlsx']) {
  await tb.writeFile(`/workspace/${k}.cjs`, readFileSync(join(gens, `${k}.cjs`)));
  out[`least_${k}`] = await least(`${k}.cjs`, [`out.${k}`]);
}
await tb.destroy();
console.log(JSON.stringify(out));
process.exit(0);
