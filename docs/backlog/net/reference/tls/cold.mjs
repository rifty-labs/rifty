import fs from 'node:fs'; // Cold read + compile + instantiate + _initialize of a wasm in a Chromium worker, fresh browser each time; gzip as a CDN sends it.
import http from 'node:http';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
const { chromium } = createRequire(import.meta.url)('@playwright/test');
const files = Object.fromEntries(
  ['base', 'tls'].map((n) => [
    n,
    gzipSync(fs.readFileSync(`${process.argv[2]}/${n}.wasm`), { level: 9 }),
  ]),
);
const worker = `onmessage = ({ data }) => { const t = performance.now(); const x = new XMLHttpRequest(); x.open('GET', data, false); x.responseType = 'arraybuffer'; x.send(); const t1 = performance.now(); const m = new WebAssembly.Module(x.response); const t2 = performance.now(); const im = {}; let mem; for (const { module, name } of WebAssembly.Module.imports(m)) (im[module] ??= {})[name] = name === 'random_get' ? (p, n) => (crypto.getRandomValues(new Uint8Array(mem.buffer, p, n)), 0) : () => 0; const i = new WebAssembly.Instance(m, im).exports; mem = i.memory; i._initialize(); postMessage([t1 - t, t2 - t1, performance.now() - t2]); };`;
const s = http
  .createServer((q, r) => {
    const n = q.url.slice(1).split('?')[0];
    if (files[n])
      return r
        .writeHead(200, {
          'content-type': 'application/wasm',
          'content-encoding': 'gzip',
          'cache-control': 'no-store',
        })
        .end(files[n]);
    r.writeHead(200, { 'content-type': n === 'w.js' ? 'text/javascript' : 'text/html' }).end(
      n === 'w.js' ? worker : '<p>x',
    );
  })
  .listen(0);
await new Promise((ok) => s.on('listening', ok));
const at = `http://localhost:${s.address().port}/`;
const all = { base: [], tls: [] };
for (let i = 0; i < 8; i++)
  for (const n of i % 2 ? ['base', 'tls'] : ['tls', 'base']) {
    const b = await chromium.launch();
    const p = await b.newPage();
    await p.goto(at);
    all[n].push(
      await p.evaluate(
        (n) =>
          new Promise((ok) => {
            const w = new Worker('/w.js');
            w.onmessage = (e) => ok(e.data);
            w.postMessage(`/${n}`);
          }),
        n,
      ),
    );
    await b.close();
  }
const med = (l) => l.sort((a, b) => a - b)[l.length >> 1].toFixed(1);
for (const [n, l] of Object.entries(all))
  console.log(
    n,
    'KB gz',
    (files[n].length / 1024) | 0,
    'read',
    med(l.map((x) => x[0])),
    'compile',
    med(l.map((x) => x[1])),
    'start',
    med(l.map((x) => x[2])),
    'total',
    med(l.map((x) => x[0] + x[1] + x[2])),
    'ms',
  );
process.exit();
