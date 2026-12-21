// Throwaway feasibility probe (README §Candidates, V8 snapshot): does isolated-vm's
// `Isolate.createSnapshot` take the guest bundle at all, and what does an isolate from it cost
// against today's fresh isolate + cached compile + boot? The bridge in the snapshot is a stub of
// plain functions (a snapshot holds no host callback): this measures the floor of the idea, not a
// working guest. From the repo root, after the build:
//   node docs/backlog/distribution/reference/isolate-host-exec-phase-breakdown/snapshot-feasibility.mjs [n]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const pkg = join(repo, 'packages/isolate-host');
const ivm = createRequire(join(pkg, 'x.cjs'))('isolated-vm');
const n = Number(process.argv[2] ?? 20);
const guest = readFileSync(join(pkg, 'dist/guest.js'), 'utf8');
const now = () => Number(process.hrtime.bigint()) / 1e6;
const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const STUB = `globalThis.__riftyIsolateHost = Object.freeze({
  timeOrigin: 0, allowSharedArrayBuffer: true, functions: Object.freeze([]),
  write() {}, timerStart() {}, timerClear() {}, now() { return 0; }, exhausted() {},
  call() { return 0; }, random(n) { return new Uint8Array(n); },
});`;
const MB = 2 ** 20;

// Today's path (child/main.ts): fresh isolate, context, bridge eval, cached compile, boot.
let cachedData;
const fresh = async () => {
  const t0 = now();
  const iso = new ivm.Isolate({ memoryLimit: 256 });
  const ctx = await iso.createContext();
  await ctx.eval(STUB);
  const script = await iso.compileScript(guest, {
    filename: 'rifty-isolate-guest.js',
    ...(cachedData ? { cachedData } : { produceCachedData: true }),
  });
  cachedData ??= script.cachedData;
  await script.run(ctx);
  const t1 = now();
  const heap = iso.getHeapStatisticsSync();
  iso.dispose();
  return { ms: t1 - t0, heapMiB: heap.used_heap_size / MB, totalMiB: heap.total_heap_size / MB };
};

// As shipped: the snapshot creator's context has no WebAssembly, which the bundle reads at load.
let error;
try {
  ivm.Isolate.createSnapshot([{ code: STUB }, { code: guest, filename: 'rifty-isolate-guest.js' }]);
} catch (e) {
  error = String(e?.message ?? e);
}
// The floor only: a stub WebAssembly the bundle captures (so its wasm paths are broken), removed after.
const WASM_STUB = `globalThis.WebAssembly = { Module: function Module() {}, Instance: function Instance() {},
  Memory: function Memory() {}, Table: function Table() {}, Global: function Global() {} };
WebAssembly.Instance.prototype = { get exports() { return {}; } };
WebAssembly.Memory.prototype = { get buffer() { return new ArrayBuffer(0); } };`;
let snapshot;
let stubError;
const t0 = now();
try {
  snapshot = ivm.Isolate.createSnapshot([
    { code: STUB },
    { code: WASM_STUB },
    { code: guest, filename: 'rifty-isolate-guest.js' },
    { code: 'delete globalThis.WebAssembly;' },
  ]);
} catch (e) {
  stubError = String(e?.message ?? e);
}
const createMs = now() - t0;
const fromSnapshot = async () => {
  const t0 = now();
  const iso = new ivm.Isolate({ memoryLimit: 256, snapshot });
  const ctx = await iso.createContext();
  const ok = await ctx.eval('typeof globalThis.__riftyGuest?.runFile', { copy: true });
  const t1 = now();
  const heap = iso.getHeapStatisticsSync();
  iso.dispose();
  return {
    ms: t1 - t0,
    ok,
    heapMiB: heap.used_heap_size / MB,
    totalMiB: heap.total_heap_size / MB,
  };
};

await fresh();
const a = [];
for (let i = 0; i < n; i++) a.push(await fresh());
const b = [];
if (snapshot) {
  await fromSnapshot();
  for (let i = 0; i < n; i++) b.push(await fromSnapshot());
}
const sum = (xs, k) => (xs.length ? median(xs.map((x) => x[k])).toFixed(1) : '—');
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      n,
      today: { ms: sum(a, 'ms'), usedHeapMiB: sum(a, 'heapMiB'), totalHeapMiB: sum(a, 'totalMiB') },
      asShipped: error ?? 'created',
      withWasmStub: stubError
        ? { error: stubError }
        : {
            createMs: createMs.toFixed(0),
            snapshotMiB: (snapshot.copy().byteLength / MB).toFixed(1),
            ms: sum(b, 'ms'),
            guestEntry: b[0]?.ok,
            usedHeapMiB: sum(b, 'heapMiB'),
            totalHeapMiB: sum(b, 'totalMiB'),
          },
    },
    null,
    1,
  ),
);
