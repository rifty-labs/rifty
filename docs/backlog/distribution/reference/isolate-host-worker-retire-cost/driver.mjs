// One consumer process over one variant build (public API only):
//   node driver.mjs --pkg <variant dir> --artifact <template.tar.gz> --out <dir>
//                   [--seq rotation|<row>] [--conc 1] [--calls 300] [--idle-ms 0]
// `--conc K` sandboxes, each its own loop of `--calls` calls (rotation: empty, pdf, xlsx, docx, pptx, runCode;
// box b starts at row b). `--idle-ms`: after the series, the pool is left idle that long, the workers' smaps read
// at 0.2 / 1 / 3 / 6 / 10 / 15 / 20 / 30 s. Writes <out>/calls.json (consumer side), <out>/plog/*.jsonl (workers),
// <out>/rss.json (every live worker's VmRSS each 20 ms: pool total and per-worker peak), <out>/smaps.json.
// `--out` absent or empty (a second run's logs would land beside the first's). Exit 1 if any call was not ok.
import childProcess from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { smapsKinds } from './smaps.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const pkg = arg('--pkg');
const out = arg('--out');
const seq = arg('--seq', 'rotation');
const conc = Number(arg('--conc', 1));
const calls = Number(arg('--calls', 300));
const idleMs = Number(arg('--idle-ms', 0));
if (existsSync(out) && readdirSync(out).length > 0)
  throw new Error(`${out} not empty: give a fresh --out`);
const artifact = readFileSync(arg('--artifact'));
mkdirSync(out, { recursive: true });
const plog = join(pkg, 'dist/plog');
rmSync(plog, { recursive: true, force: true });

const now = () => performance.timeOrigin + performance.now();
const workers = new Map(); // pid -> { spawned, exited }
const writes = []; // { call, pid, t }: the pool's request line for a call written to a worker
const spawn = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function (...a) {
  const r = spawn.apply(this, a);
  const w = { pid: this.pid, spawned: now(), exited: undefined, retireFrame: undefined, cpu: 0 };
  workers.set(this.pid, w);
  this.on('exit', () => {
    w.exited = now();
  });
  // fd 3 beside the pool's parser: when this worker's `retire` frame (kind 5) arrived.
  let fb = Buffer.alloc(0);
  this.stdio[3]?.on('data', (chunk) => {
    fb = Buffer.concat([fb, chunk]);
    while (fb.length >= 9 && fb.length >= 9 + fb.readUInt32BE(0)) {
      if (fb[4] === 5 && w.retireFrame === undefined) w.retireFrame = now();
      fb = fb.subarray(9 + fb.readUInt32BE(0));
    }
  });
  const stdin = this.stdin;
  const write = stdin.write;
  const pid = this.pid;
  stdin.write = function (chunk, encoding, cb) {
    if (chunk instanceof Uint8Array && chunk[0] === 0x7b) {
      const head = Buffer.from(
        chunk.buffer,
        chunk.byteOffset,
        Math.min(256, chunk.byteLength),
      ).toString('latin1');
      const m = /^\{"type":"run"[^}]*?"call":(\d+)/.exec(head);
      if (m) writes.push({ call: Number(m[1]), pid, t: now() });
    } else if (typeof chunk === 'string' && chunk.startsWith('{"type":"run"')) {
      const m = /"call":(\d+)/.exec(chunk);
      if (m) writes.push({ call: Number(m[1]), pid, t: now() });
    }
    return write.call(this, chunk, encoding, cb);
  };
  return r;
};

const vmrss = (pid) => {
  try {
    return (
      Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) * 1024
    );
  } catch {
    return 0;
  }
};
// utime + stime, clock ticks (100/s): the worker's CPU, last read while alive.
const cpu = (pid) => {
  try {
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return Number(f[11]) + Number(f[12]);
  } catch {
    return undefined;
  }
};
const rss = { peak: {}, totalPeak: 0, totalPeakAt: 0, samples: 0, overlapMs: 0 };
const sampler = setInterval(() => {
  let total = 0;
  let live = 0;
  for (const w of workers.values()) {
    if (w.exited) continue;
    const r = vmrss(w.pid);
    total += r;
    w.cpu = cpu(w.pid) ?? w.cpu;
    if (r > 0) live++;
    rss.peak[w.pid] = Math.max(rss.peak[w.pid] ?? 0, r);
  }
  rss.samples++;
  // Two or more workers alive at once (20 ms samples): how long a replacement overlaps the one it replaces.
  if (live >= 2) rss.overlapMs += 20;
  if (total > rss.totalPeak) {
    rss.totalPeak = total;
    rss.totalPeakAt = now();
  }
}, 20);

const { createSandbox, registerTemplate, runCode } = await import(
  pathToFileURL(resolve(pkg, 'dist/index.js')).href
);
const fixtures = join(pkg, 'tests/fixtures/template');
const template = await registerTemplate(artifact);
const RUNCODE =
  'const a=[];for(let i=0;i<200000;i++)a.push({i,s:String(i)});console.log(JSON.stringify(a).length)';
const ROWS = {
  empty: { file: 'empty.cjs' },
  pdf: { file: 'pdf.cjs', args: ['out.pdf'] },
  xlsx: { file: 'xlsx.cjs', args: ['out.xlsx'] },
  docx: { file: 'docx.cjs', args: ['out.docx'] },
  pptx: { file: 'pptx.cjs', args: ['out.pptx'] },
  runCode: { code: RUNCODE },
};
const ROTATION = ['empty', 'pdf', 'xlsx', 'docx', 'pptx', 'runCode'];
const boxes = [];
for (let b = 0; b < conc; b++) {
  const sb = await createSandbox({ template });
  await sb.writeFile('/workspace/empty.cjs', '');
  for (const f of ['pdf.cjs', 'xlsx.cjs', 'docx.cjs', 'pptx.cjs'])
    await sb.writeFile(`/workspace/${f}`, readFileSync(join(fixtures, f)));
  boxes.push(sb);
}
const record = [];
const t00 = now();
await Promise.all(
  boxes.map(async (sb, b) => {
    for (let i = 0; i < calls; i++) {
      const row = seq === 'rotation' ? ROTATION[(i + b) % ROTATION.length] : seq;
      const spec = ROWS[row];
      const t0 = now();
      const r = spec.code
        ? await runCode(spec.code, { timeoutMs: 60_000 })
        : await sb.exec(spec.file, { args: spec.args ?? [], timeoutMs: 60_000 });
      const t1 = now();
      const ok = r.exitCode === 0 && !r.termination && !r.stateRefused;
      record.push({
        box: b,
        i,
        row,
        t0,
        t1,
        ok,
        ...(ok ? {} : { err: JSON.stringify(r).slice(0, 300) }),
      });
    }
  }),
);
const t11 = now();
const smaps = [];
if (idleMs > 0) {
  const marks = [200, 1000, 3000, 6000, 10000, 15000, 20000, 30000].filter((m) => m <= idleMs);
  for (const m of marks) {
    await new Promise((r) => setTimeout(r, Math.max(0, t11 + m - now())));
    for (const w of workers.values())
      if (!w.exited) {
        try {
          smaps.push({ at: m, pid: w.pid, kinds: smapsKinds(w.pid) });
        } catch {}
      }
  }
}
clearInterval(sampler);
writeFileSync(
  join(out, 'calls.json'),
  JSON.stringify({
    seq,
    conc,
    calls,
    t00,
    t11,
    record,
    writes,
    workers: [...workers.values()],
    loads: loadavg(),
  }),
);
writeFileSync(join(out, 'rss.json'), JSON.stringify(rss));
writeFileSync(join(out, 'smaps.json'), JSON.stringify(smaps));
// Workers killed by stdin end write nothing more: copy their logs once the pool is gone.
for (const w of workers.values()) if (!w.exited) process.kill(w.pid, 'SIGKILL');
await new Promise((r) => setTimeout(r, 100));
if (existsSync(plog)) cpSync(plog, join(out, 'plog'), { recursive: true });
const bad = record.filter((r) => !r.ok);
console.error(
  `${out}: ${record.length} calls, ${bad.length} not ok, ${workers.size} workers, ${((t11 - t00) / 1000).toFixed(0)} s`,
);
if (bad.length) console.error(bad[0].err);
process.exit(bad.length ? 1 : 0);
