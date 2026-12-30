import type { ParityCase } from '../../src/types.ts';

/**
 * `data:` and `blob:` have no connection: a program's dispatcher (undici's, set for all as `gemini-cli` does)
 * is not asked for them, and a body nobody reads holds no process. Yoga, under Ink, reads its wasm so.
 */
export default {
  kind: 'http',
  nodeFetch: true,
  code: `
const { Buffer } = require('node:buffer');
const base64 = (n) => 'data:application/octet-stream;base64,' + Buffer.alloc(n, 97).toString('base64');
const told = (error) => [error.name, error.message, error.cause && error.cause.message].join(' / ');
const describe = (r) => [r.status, r.statusText, r.ok, r.type, r.redirected, r.url.slice(0, 30), JSON.stringify([...r.headers])].join(' ');
const forms = {
  arrayBuffer: async (r) => (await r.arrayBuffer()).byteLength,
  text: async (r) => (await r.text()).length,
  reader: async (r) => {
    let size = 0;
    for (const reader = r.body.getReader(); ; ) {
      const { done, value } = await reader.read();
      if (done) return size;
      size += value.length;
    }
  },
  clone: async (r) => {
    const copy = r.clone();
    return [(await copy.arrayBuffer()).byteLength, (await r.arrayBuffer()).byteLength].join();
  },
};
const all = async (when) => {
  for (const n of [0, 1, 49152, 65535, 65536, 65537, 71736, 10000000]) {
    const sizes = [];
    for (const read of Object.values(forms)) sizes.push(await read(await fetch(base64(n))));
    console.log(when, n, ...sizes);
  }
  console.log(describe(await fetch('data:text/plain;charset=utf-8,h%C3%A9')), await (await fetch('data:,h%C3%A9')).text());
  const url = URL.createObjectURL(new Blob(['hi'], { type: 'text/x' }));
  console.log(describe(await fetch(url)).replace(/blob:\\S*/, 'blob:'), await (await fetch(url)).text());
  URL.revokeObjectURL(url);
  for (const bad of [url, 'data:', 'about:blank', 'file:///nowhere', 'gopher://x'])
    await fetch(bad).then(describe, told).then((said) => console.log(bad.slice(0, 5), said));
  const stopped = AbortSignal.abort(new Error('stop'));
  await fetch(base64(1), { signal: stopped }).catch((error) => console.log(told(error)));
  console.log(new Uint8Array(await new Response(Buffer.alloc(200000, 98)).arrayBuffer()).length);
  console.log((await new Request('http://x', { method: 'POST', body: Buffer.alloc(200000, 98) }).text()).length);
};
(async () => {
  await all('own');
  const key = Symbol.for('undici.globalDispatcher.1');
  const before = globalThis[key];
  const dispatcher = { dispatch() { console.log('asked'); return true; } };
  globalThis[key] = dispatcher;
  await all('program');
  globalThis[key] = before;
  console.log((await fetch(base64(70000), { dispatcher })).status);
  await fetch(base64(200000)); // nobody reads it
})();
`,
} satisfies ParityCase;
