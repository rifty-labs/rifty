// Observe the host's backing stores while the guest is still inside a single drain.
import { writeSync } from 'node:fs';
import { createRequire } from 'node:module';

const host = process;
const samples = [];
globalThis.sample = (sum) => {
  globalThis.gc();
  globalThis.gc();
  const { arrayBuffers, heapUsed } = host.memoryUsage();
  samples.push([sum, arrayBuffers, heapUsed]);
};

const code = `
const { Buffer } = require('node:buffer');
let sum = 0;
function tail() {
  if (++sum < 524288) process.nextTick(tail);
  else sample(sum);
}
function step(chunk) {
  sum += chunk[0];
  if (sum === 256 || sum % 4096 === 0) sample(sum);
  if (sum < 16384) process.nextTick(step, Buffer.alloc(4096, 1));
  else process.nextTick(tail);
}
sample(0);
process.nextTick(step, Buffer.alloc(4096, 1));
`;

if (host.argv[2] === 'guest') {
  const { MemoryFsSync, setSyncMirror } = await import('@riftydev/vfs/internal');
  const { runNodeEntry } = await import('../src/builtins/node-entry-public.ts');
  const { installProcessGlobals } = await import('../src/builtins/process.ts');
  const { installTimerGlobals } = await import('../src/builtins/timers.ts');
  const { drainProgramEntry } = await import('../src/internal/event-loop-keepalive.ts');
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/ticks.cjs': code });
  setSyncMirror(vfs);
  installProcessGlobals();
  installTimerGlobals();
  await drainProgramEntry(runNodeEntry({ vfs, entryPath: '/ticks.cjs', cwd: '/' }));
} else {
  new Function('require', code)(createRequire(import.meta.url));
  await new Promise((resolve) => setImmediate(resolve));
}
writeSync(1, JSON.stringify(samples));
