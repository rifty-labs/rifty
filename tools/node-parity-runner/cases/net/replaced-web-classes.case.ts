import type { ParityCase } from '../../src/types.ts';

// A test environment (vitest's jsdom) puts its own web classes on the global object: Node's modules work on.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const names = ['Event', 'CustomEvent', 'MessageEvent', 'CloseEvent', 'EventTarget', 'DOMException', 'Blob', 'File', 'FormData', 'WebSocket'];
    const http = require('node:http');
    const net = require('node:net');
    const { once, EventEmitter } = require('node:events');
    const { MessageChannel } = require('node:worker_threads');
    const { setTimeout: sleep } = require('node:timers/promises');
    const { gzipSync, gunzipSync } = require('node:zlib');
    const kept = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    for (const name of names)
      Object.defineProperty(globalThis, name, { value: { [name]: class {} }[name], writable: true, configurable: true });
    const row = async (name, run) => {
      try { console.log(name, await run()); } catch (e) { console.log(name, 'throws', e.name, e.message); }
    };
    const closed = (server) => new Promise((resolve) => server.close(() => resolve('closed')));
    (async () => {
      await row('http', async () => {
        const server = http.createServer((req, res) => res.end('answer ' + req.url));
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const res = await new Promise((resolve, reject) => http.get({ port: server.address().port, host: '127.0.0.1', path: '/a', agent: false }, resolve).on('error', reject));
        let body = '';
        for await (const chunk of res) body += chunk;
        return [body, await closed(server)];
      });
      await row('net', async () => {
        const server = net.createServer();
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        return await closed(server);
      });
      await row('MessageChannel', async () => {
        const { port1, port2 } = new MessageChannel();
        port2.postMessage({ a: 1 });
        const [first] = await once(port1, 'message');
        port1.close();
        return first;
      });
      await row('abort', async () => {
        const controller = new AbortController();
        const waits = once(new EventEmitter(), 'x', { signal: controller.signal });
        controller.abort();
        return waits;
      });
      await row('AbortSignal.timeout', () => sleep(5000, 1, { signal: AbortSignal.timeout(5) }));
      await row('Response', async () => [await new Response('text').text(), (await new Response('ab').blob()).size]);
      await row('blob', async () => {
        require('node:fs').writeFileSync('blob.txt', 'abc');
        const blobs = [await require('node:fs').openAsBlob('blob.txt'), await require('node:stream/consumers').blob(require('node:stream').Readable.from(['ab']))];
        return Promise.all(blobs.map((blob) => blob.text()));
      });
      await row('blob of blobs', () => {
        const { Blob } = require('node:buffer');
        return require('node:stream/consumers').buffer(require('node:stream').Readable.from([new Blob(['ab']), 'c'])).then(String);
      });
      await row('zlib', () => gunzipSync(gzipSync('x')).toString());
      for (const [name, own] of kept) Object.defineProperty(globalThis, name, own);
    })();
  `,
} satisfies ParityCase;
