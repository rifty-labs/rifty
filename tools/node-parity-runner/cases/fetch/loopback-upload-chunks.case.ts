/** Pieces of a streamed loopback upload: what undici's `socket.write` takes, as bytes; what it refuses, and when. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  nodeFetch: true,
  drainCapMs: 10_000,
  code: `
    const http = require('node:http');
    const { Readable } = require('node:stream');
    const seen = new Map();
    const server = http.createServer((req, res) => {
      const parts = [];
      seen.set(req.url, new Promise((resolve) => {
        const got = () => Buffer.concat(parts).toString('hex');
        req.on('data', (d) => parts.push(d));
        req.on('error', (e) => resolve(e.code + ' after ' + got()));
        req.on('end', () => {
          resolve((req.headers['transfer-encoding'] ?? 'content-length ' + req.headers['content-length']) + ' ' + got());
          res.end();
        });
      }));
    });
    const rs = (chunks) => new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(x); c.close(); } });
    const rows = {
      strings: () => ({ body: rs(['{"a":1}', '\\n', '{"b":2}']) }),
      'string then buffer': () => ({ body: rs(['one ', Buffer.from('two')]) }),
      'utf-8 and a lone surrogate': () => ({ body: rs(['é€😀', '\\ud800']) }),
      Uint16Array: () => ({ body: rs([new Uint16Array([0x4142, 0x4344])]) }),
      'Uint16Array at an offset': () => ({ body: rs([new Uint16Array(new Uint8Array([1, 2, 3, 4, 5, 6]).buffer, 2, 1)]) }),
      'DataView at an offset': () => ({ body: rs([new DataView(new Uint8Array([1, 2, 3, 4]).buffer, 1, 2)]) }),
      'Float64Array, BigInt64Array': () => ({ body: rs([new Float64Array([1]), new BigInt64Array([2n])]) }),
      'Uint8Array over a SharedArrayBuffer': () => ({ body: rs([new Uint8Array(new SharedArrayBuffer(2)).fill(7)]) }),
      'empty pieces': () => ({ body: rs(['', new Uint8Array(0), new ArrayBuffer(0), 'a']) }),
      'only empty pieces': () => ({ body: rs(['', new ArrayBuffer(0)]) }),
      'ReadableStream.from': () => ({ body: ReadableStream.from(['a', 'b']) }),
      'async generator': () => ({ body: ReadableStream.from((async function* () { yield 'line1\\n'; yield 'line2\\n'; })()) }),
      'Readable.toWeb': () => ({ body: Readable.toWeb(Readable.from(['a', 'b'])) }),
      'JSON lines': () => ({
        body: rs([{ a: 1 }, { b: 2 }]).pipeThrough(new TransformStream({ transform(o, c) { c.enqueue(JSON.stringify(o) + '\\n'); } })),
      }),
      'string within its content-length': () => ({ body: rs(['é']), headers: { 'content-length': '2' } }),
      'string past its content-length': () => ({ body: rs(['é']), headers: { 'content-length': '1' } }),
      ArrayBuffer: () => ({ body: rs([new Uint8Array([1, 2, 3]).buffer]) }),
      SharedArrayBuffer: () => ({ body: rs([new SharedArrayBuffer(2)]) }),
      number: () => ({ body: rs([42]) }),
      null: () => ({ body: rs([null]) }),
      object: () => ({ body: rs([{}]) }),
      boolean: () => ({ body: rs([true]) }),
      'String object': () => ({ body: rs([new String('x')]) }),
      'string then ArrayBuffer': () => ({ body: rs(['a', new ArrayBuffer(2)]) }),
      'string then number': () => ({ body: rs(['a', 42]) }),
    };
    const shown = (e) => e && [e.name, e.code, e.message].filter((x) => x !== undefined).join(' ');
    server.listen(0, '127.0.0.1', async () => {
      const base = 'http://127.0.0.1:' + server.address().port;
      const lines = [];
      let n = 0;
      const send = async (name, url, init, asked = url) => {
        try {
          const res = await fetch(asked, init);
          await res.arrayBuffer();
          lines.push([name, url, String(res.status)]);
        } catch (e) {
          lines.push([name, url, 'THROW ' + shown(e) + ' | ' + shown(e.cause)]);
        }
      };
      for (const [name, make] of Object.entries(rows))
        await send(name, base + '/' + n++, { method: 'POST', duplex: 'half', ...make() });
      const url = base + '/' + n++;
      await send('through a Request', url, undefined, new Request(url, { method: 'POST', duplex: 'half', body: rs(['req', '!']) }));
      await (await fetch(base + '/last')).arrayBuffer();
      for (const [name, url, client] of lines)
        console.log(name + ': ' + client + ' | server ' + (await (seen.get(new URL(url).pathname) ?? 'saw nothing')));
      server.close();
    });
  `,
};

export default c;
