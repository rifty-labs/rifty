import { crc32, gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';

// A fresh realm, before the builtins (including undici's early require) capture WebAssembly.
const probe = `
onmessage = async ({ data: root }) => {
  try {
    const calls = [];
    let memory;
    for (const key of ['Module', 'Instance', 'compile', 'instantiate', 'compileStreaming', 'instantiateStreaming']) {
      WebAssembly[key] = new Proxy(WebAssembly[key], {
        construct(target, args) {
          calls.push(key);
          const result = Reflect.construct(target, args);
          if (key === 'Instance') memory = result.exports.memory;
          return result;
        },
        apply(target, self, args) {
          calls.push(key);
          return Reflect.apply(target, self, args);
        },
      });
    }
    const { loadBuiltin } = await import(root + '/runtime-js/src/builtins/index.ts');
    const z = loadBuiltin('zlib');
    const before = calls.slice();
    const observed = [];
    for (const key of ['WebAssembly', 'TextEncoder', 'Uint32Array', 'DataView', 'ArrayBuffer', 'Uint8Array', 'Buffer']) {
      const original = globalThis[key];
      try {
        globalThis[key] = undefined;
        const crc = z.crc32('hello');
        const packed = z.gzipSync('hello');
        observed.push([key, crc, packed[9], z.unzipSync(packed).toString()]);
      } finally {
        globalThis[key] = original;
      }
    }
    const first = calls.slice();
    const { Transform } = loadBuiltin('stream');
    for (const name of ['Deflate','Inflate','Gzip','Gunzip','DeflateRaw','InflateRaw','Unzip']) {
      const stream = new z[name]();
      if (!(stream instanceof Transform)) throw new Error(name + ' has a different stream core');
      stream.destroy();
    }
    const sizes = [];
    // Retain the streams so finalization cannot hide a missing close.
    const streams = [];
    for (let i = 0; i < 1000; i++) {
      const d = z.createDeflate();
      streams.push(d);
      await new Promise((resolve, reject) => {
        d.on('error', reject).on('close', resolve).resume();
        d.write('abc', () => {
          if (i % 3 === 0) d.close();
          if (i % 3 === 1) d.destroy();
          if (i % 3 === 2) d.end();
        });
      });
      if (i === 9 || i === 999) sizes.push(memory.buffer.byteLength);
    }
    postMessage({ before, first, calls, sizes, observed, freed: streams.every(s => s._handle === null) });
  } catch (e) { postMessage({ error: e.stack }); }
};
`;

test('one lazy zlib instance reuses memory after close, destroy and end', async ({ page }) => {
  await page.goto('/unit-harness.html');
  const result = await page.evaluate(
    async ({ source, root }) => {
      const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const worker = new Worker(url, { type: 'module' });
      try {
        return await new Promise<{ sizes: number[] }>((resolve, reject) => {
          worker.onmessage = ({ data }) =>
            data.error ? reject(new Error(data.error)) : resolve(data);
          worker.onerror = (e) => reject(new Error(e.message));
          worker.postMessage(root);
        });
      } finally {
        worker.terminate();
        URL.revokeObjectURL(url);
      }
    },
    { source: probe, root: new URL(`/@fs${process.cwd()}/packages`, page.url()).href },
  );
  expect(result).toMatchObject({
    observed: [
      'WebAssembly',
      'TextEncoder',
      'Uint32Array',
      'DataView',
      'ArrayBuffer',
      'Uint8Array',
      'Buffer',
    ].map((key) => [
      key,
      crc32('hello'),
      process.platform === 'linux' ? gzipSync('hello')[9] : 3,
      'hello',
    ]),
    before: [],
    first: ['Module', 'Instance'],
    calls: ['Module', 'Instance'],
    freed: true,
  });
  test.info().annotations.push({
    type: 'wasm memory after 10 and 1,000 streams',
    description: JSON.stringify(result.sizes),
  });
  expect(result.sizes).toHaveLength(2);
  expect(result.sizes[1]).toBe(result.sizes[0]);
});
