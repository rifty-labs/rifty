import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
// A warm sandbox exec's guest side in a Node vm context, for a CPU profile isolated-vm cannot give (its profiler
// slows a run ~10× at ~30 samples): fresh context + fresh Script per run (a same-length suffix misses V8's compilation
// cache, the code cache is accepted), the cache of the top level only — as isolate-host's worker. Not the isolate path:
// orders candidates, never a number of record. Timed: top-level, restoreLayered (pack not copied), runFile (setUp +
// entry + program + drain). PACK: a v3 pack (`packTemplate` of the template's files).
//   node [--cpu-prof --cpu-prof-interval 50] exec-vm.mjs [--post-run-cache] PKG GUEST PACK N file=source...
// --post-run-cache: the cache taken from the first run's Script after it ran (V8 then holds the functions the run
// compiled lazily) — what isolated-vm 7.0.2 cannot produce (`produceCachedData` is a compile option only).
import vm from 'node:vm';
const args = process.argv.slice(2);
const postRun = args[0] === '--post-run-cache' && args.shift() !== undefined;
const [pkg, guest, packFile, nS, ...files] = args;
const c = await import(pathToFileURL(join(pkg, 'dist/codec.js')).href);
const base = readFileSync(guest, 'utf8');
const src = (i) => `${base}\n//${String(i).padStart(8, '0')}`;
let cachedData = new vm.Script(src(0), {
  filename: 'rifty-isolate-guest.js',
  produceCachedData: true,
}).createCachedData();
const pack = new Uint8Array(readFileSync(packFile));
const index = c.templateIndex(pack);
const fs = new c.LayeredFsSync(index);
const runs = files.map((f) => {
  const [name, ...rest] = f.split('=');
  fs.writeFileSync(`/workspace/${name}`, rest.join('='));
  return name;
});
const state = c.writeLayeredState(fs, { maxBytes: 2 ** 30 });
const ph = Object.fromEntries(runs.map((f) => [f, { top: [], restore: [], run: [] }]));
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
let k = 1;
for (let i = 0; i < Number(nS); i++)
  for (const file of runs) {
    const script = new vm.Script(src(k++), { filename: 'rifty-isolate-guest.js', cachedData });
    if (script.cachedDataRejected) throw new Error('cache rejected');
    const ctx = vm.createContext({});
    const U8 = vm.runInContext('Uint8Array', ctx);
    const timers = new Map();
    const ref = { guest: undefined };
    const origin = performance.now();
    const out = [];
    const host = {
      timeOrigin: Date.now(),
      allowSharedArrayBuffer: true,
      functions: [],
      write(_fd, bytes) {
        out.push(Buffer.from(bytes).toString());
      },
      timerStart(id, ms, repeat) {
        const fire = () => {
          if (repeat) timers.set(id, setTimeout(fire, ms));
          ref.guest.fire(id);
        };
        timers.set(id, ms === 0 ? setImmediate(fire) : setTimeout(fire, ms));
      },
      timerClear(id) {
        const t = timers.get(id);
        if (t) {
          clearTimeout(t);
          clearImmediate(t);
        }
        timers.delete(id);
      },
      now: () => performance.now() - origin,
      random(n) {
        const b = new U8(n);
        for (let j = 0; j < n; j++) b[j] = (Math.random() * 256) | 0;
        return b;
      },
      exhausted() {
        throw new Error('exhausted');
      },
      call() {
        return 0;
      },
      subtleStart() {
        return 0;
      },
      subtleRelease() {},
      subtleSupports() {
        return new U8(0);
      },
    };
    ctx.__riftyIsolateHost = Object.freeze(host);
    const t0 = performance.now();
    script.runInContext(ctx);
    const t1 = performance.now();
    ref.guest = ctx.__riftyGuest;
    const guestRef = ref.guest;
    guestRef.restoreLayered(pack.buffer, state, { template: null, maxBytes: 2 ** 30 });
    const t2 = performance.now();
    let code = await guestRef.runFile(file, []);
    while (code !== 0 && typeof code !== 'number') code = guestRef.status();
    const t3 = performance.now();
    for (const t of timers.values()) {
      clearTimeout(t);
      clearImmediate(t);
    }
    if (code !== 0) throw new Error(`${file}: exit ${String(code)} ${out.join('')}`);
    if (postRun && k === 2) cachedData = script.createCachedData();
    if (i > 0) {
      ph[file].top.push(t1 - t0);
      ph[file].restore.push(t2 - t1);
      ph[file].run.push(t3 - t2);
    }
  }
for (const [f, p] of Object.entries(ph))
  console.log(
    `${f} n ${p.top.length}: top-level ${med(p.top).toFixed(2)}  restoreLayered ${med(p.restore).toFixed(2)}  runFile ${med(p.run).toFixed(2)} ms (medians)`,
  );
