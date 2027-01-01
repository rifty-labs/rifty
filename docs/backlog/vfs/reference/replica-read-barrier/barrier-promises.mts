// N one-byte files written through the replica's sync surface, N `exists()` through its async surface in the
// same turn (each behind the ADR-0643 §7 barrier); heap still held then, after a full GC.
//   batched:     all N writes, then the N reads (audit E03's form)
//   interleaved: write f_i, exists(f_i), write f_i+1, …
// From the repository root:
//   node --no-warnings --experimental-transform-types --expose-gc docs/backlog/vfs/reference/replica-read-barrier/barrier-promises.mts <N> <batched|interleaved>
// COUNT=1: also the promises created while the reads are issued (async_hooks; adds its own heap).
import { createHook } from 'node:async_hooks';
import { openReplica } from './opfs-stub.mts';

const N = Number(process.argv[2] ?? 512);
const shape = process.argv[3] ?? 'batched';
if (shape !== 'batched' && shape !== 'interleaved') throw new Error(`unknown form ${shape}`);
const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('run with --expose-gc');
const one = new TextEncoder().encode('x');
const { vfs, fsSync } = await openReplica();
fsSync.mkdirSync('/p', { recursive: true });
await fsSync.flush();
if (shape === 'batched') for (let i = 0; i < N; i++) fsSync.writeFileSync(`/p/f${i}`, one);
gc();
const before = process.memoryUsage().heapUsed;
let promises = 0;
const hook = createHook({
  init(_id, type) {
    if (type === 'PROMISE') promises++;
  },
});
if (process.env.COUNT) hook.enable();
const t0 = performance.now();
const reads: Promise<boolean>[] = [];
for (let i = 0; i < N; i++) {
  if (shape === 'interleaved') fsSync.writeFileSync(`/p/f${i}`, one);
  reads.push(vfs.exists(`/p/f${i}`));
}
const issued = performance.now() - t0;
hook.disable();
gc();
const held = (process.memoryUsage().heapUsed - before) / 1e6;
const t1 = performance.now();
const found = (await Promise.all(reads)).filter(Boolean).length;
console.log(
  `N=${N} ${shape}: held ${held.toFixed(1)} MB; issued in ${issued.toFixed(0)} ms; answered in ${(performance.now() - t1).toFixed(0)} ms; found ${found}${process.env.COUNT ? `; promises while issuing ${promises}` : ''}`,
);
process.exit(0);
