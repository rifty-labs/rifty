// A template's registration as the consumer's main thread sees it (ADR-0572 Corrections 2026-12-24):
// one consumer process, public API only. `--artifact` registered (or, with `--also`, two artifacts at
// once); prints one JSON line: the longest event-loop gap (5 ms interval), the registration's wall,
// this thread's CPU over it, the process's peak RSS (VmHWM) before and after, and the same bytes
// registered again.
//   node decode-edge.mjs --pkg DIR --artifact a.tgz [--also b.tgz]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const { registerTemplate } = await import(join(arg('--pkg'), 'dist/index.js'));
const artifacts = [arg('--artifact'), arg('--also')].filter(Boolean).map((f) => readFileSync(f));
const hwm = () =>
  Number(/VmHWM:\s+(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1]) / 1024;
const cpu = () => {
  const u = process.threadCpuUsage();
  return (u.user + u.system) / 1000;
};
const before = hwm();
let last = performance.now();
let gap = 0;
const tick = setInterval(() => {
  const now = performance.now();
  gap = Math.max(gap, now - last);
  last = now;
}, 5);
const c0 = cpu();
const t0 = performance.now();
last = t0;
await Promise.all(artifacts.map((a) => registerTemplate(a)));
const wall = performance.now() - t0;
const mainCpu = cpu() - c0;
await new Promise((r) => setTimeout(r, 10));
clearInterval(tick);
const t1 = performance.now();
await registerTemplate(artifacts[0]);
const again = performance.now() - t1;
console.log(JSON.stringify({ gap, wall, mainCpu, hwmBefore: before, hwm: hwm(), again }));
process.exit(0);
