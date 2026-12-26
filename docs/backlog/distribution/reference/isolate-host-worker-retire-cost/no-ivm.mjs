// Control without isolated-vm: plain Node, guest-like ArrayBuffers of 128 KiB–32 MiB (log-uniform) made, filled, kept
// a few at a time and dropped, on the main thread or spread over N worker_threads; every 10th a 1 KiB buffer kept
// (pins, as a run's small leftovers do), unless --no-pins. Then everything dropped, GC, 1 s idle, and the process read:
// VmRSS, glibc's mallinfo2 (minfo.node, measurement only), smaps kinds.
//   node --expose-gc no-ivm.mjs --addon minfo.node [--threads 0|N] [--iters 300] [--live 4] [--no-pins]
// Run it with and without GLIBC_TUNABLES=glibc.malloc.mmap_threshold=131072 in its environment. Prints one JSON line.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { smapsKinds } from './smaps.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const MiB = 1024 * 1024;

function churn({ iters, live, pins, seed }) {
  let x = seed;
  const rand = () => {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    return x / 2 ** 31;
  };
  const held = [];
  const kept = [];
  for (let i = 0; i < iters; i++) {
    const size = Math.round(128 * 1024 * 256 ** rand());
    const b = Buffer.allocUnsafeSlow(size);
    b.fill(i & 255);
    held.push(b);
    if (held.length > live) held.shift();
    if (pins && i % 10 === 0) kept.push(Buffer.allocUnsafeSlow(1024));
  }
  held.length = 0;
  globalThis.gc?.();
  return kept.length;
}

if (!isMainThread) {
  churn(workerData);
  globalThis.gc?.();
  parentPort.postMessage('done');
  // Stays alive (its thread's arena stays bound) until the main thread has read.
  parentPort.on('message', () => process.exit(0));
} else {
  const threads = Number(arg('--threads', 0));
  const iters = Number(arg('--iters', 300));
  const live = Number(arg('--live', 4));
  const pins = !process.argv.includes('--no-pins');
  const minfo = createRequire(import.meta.url)(arg('--addon'));
  const rss = () =>
    Number(/VmRSS:\s+(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1]) / 1024;
  const before = { rss: rss(), ...minfo.info() };
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  const workers = [];
  if (threads === 0) churn({ iters, live, pins, seed: 1 });
  else {
    await Promise.all(
      Array.from({ length: threads }, (_, k) => {
        const w = new Worker(new URL(import.meta.url), {
          workerData: { iters, live, pins, seed: k + 1 },
        });
        workers.push(w);
        return new Promise((r) => w.once('message', r));
      }),
    );
  }
  const wall = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  globalThis.gc?.();
  await new Promise((r) => setTimeout(r, 1000));
  const m = minfo.info();
  const after = {
    rss: rss(),
    arena: m.arena / MiB,
    free: m.fordblks / MiB,
    used: m.uordblks / MiB,
    mmapped: m.hblkhd / MiB,
    narenas: m.narenas,
    smaps: Object.fromEntries(
      Object.entries(smapsKinds(process.pid)).map(([k, v]) => [k, Math.round(v / MiB)]),
    ),
  };
  console.log(
    JSON.stringify({
      tunables: process.env.GLIBC_TUNABLES ?? '',
      threads,
      iters,
      live,
      pins,
      wallMs: Math.round(wall),
      cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      before: { rss: Math.round(before.rss), arena: Math.round(before.arena / MiB) },
      after,
    }),
  );
  for (const w of workers) w.postMessage('exit');
  process.exit(0);
}
