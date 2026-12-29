import type { ParityCase } from '../../src/types.ts';

/**
 * The reply is whole by its framing and the program has not called `end()`. A client that leaves with
 * it closes the connection, but for an `end()` already on its way; whoever wrote the bytes.
 */
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const { Readable, pipeline } = require('node:stream');
    const { createReadStream, writeFileSync } = require('node:fs');
    const sized = { 'Content-Length': 2 };
    writeFileSync('two', 'ok');
    // Longer than any wait in milliseconds rifty could take for a turn.
    const busy = () => { for (const until = Date.now() + 20; Date.now() < until; ); };
    const turns = (left, run) => setImmediate(() => (left === 1 ? run() : turns(left - 1, run)));
    const programs = {
      'end() on its way': (q, s) => { s.writeHead(200, sized); s.write('ok'); setImmediate(() => s.end()); },
      'end() later': (q, s) => { s.writeHead(200, sized); s.write('ok'); q.socket.on('close', () => s.end()); },
      'end() on its way, the thread busy': (q, s) => {
        s.writeHead(200, sized);
        s.write('ok');
        setImmediate(() => { setImmediate(() => s.end()); busy(); });
        busy();
      },
      'end() three turns away': (q, s) => { s.writeHead(200, sized); s.write('ok'); turns(3, () => s.end()); },
      'end() four turns away': (q, s) => { s.writeHead(200, sized); s.write('ok'); turns(4, () => s.end()); },
      'end() ten turns away': (q, s) => { s.writeHead(200, sized); s.write('ok'); turns(10, () => s.end()); },
      'a file': (q, s) => { s.writeHead(200, sized); createReadStream('two').pipe(s); },
      'a file, the thread busy': (q, s) => {
        s.writeHead(200, sized);
        createReadStream('two').on('data', () => setImmediate(busy)).pipe(s);
      },
      'no end()': (q, s) => { s.writeHead(200, sized); s.write('ok'); },
      'chunked, last chunk on the socket': (q, s) => { s.write('ok'); setImmediate(() => q.socket.write('0\\r\\n\\r\\n')); },
      'body on the socket': (q, s) => { s.flushHeaders(); q.socket.write('2\\r\\nok\\r\\n0\\r\\n\\r\\n'); },
      'all on the socket': (q) => q.socket.write('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nok'),
      'piped to the socket, its end on its way': (q, s, seen) => {
        async function* reply() {
          yield 'HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nok';
          await new Promise((ok) => setImmediate(ok));
        }
        // First in the row whenever it comes: here after 'close', on Node before.
        pipeline(Readable.from(reply()), q.socket, (e) => seen.unshift('piped ' + (e?.code ?? 'ok')));
      },
    };
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      for (const [name, program] of Object.entries(programs)) {
        const seen = [];
        let closed, finished;
        const left = new Promise((ok) => { closed = ok; });
        const end = new Promise((ok) => { finished = ok; });
        const server = http.createServer((q, s) => {
          for (const e of ['finish', 'close']) s.on(e, () => seen.push(e));
          s.on('finish', finished);
          q.socket.on('close', () => { seen.push('socket close'); closed(); });
          program(q, s, seen);
        });
        await new Promise((ok) => server.listen(0, ok));
        const body = await new Promise((ok) => http.get({ port: server.address().port, agent: false }, (m) => {
          let b = '';
          m.on('data', (d) => (b += d)).on('end', () => ok(b));
        }));
        // The client leaves with the whole reply, and every connection here goes with it.
        await left;
        if (name.startsWith('end()')) await end;
        await new Promise((ok) => setImmediate(ok));
        const open = await new Promise((ok) => server.getConnections((e, n) => ok(n)));
        // Node's pool decides whether the file ends ahead of the client: 151 of 160 runs on a busy machine.
        const told = name === 'a file' ? seen.filter((e, at) => e !== 'finish' || at > 0) : seen;
        console.log(name, body, told.join(', '), open);
        server.closeAllConnections();
        await new Promise((ok) => server.close(ok));
      }
      // An early whole reply: the program reads the rest of the upload.
      const server = http.createServer((q) => {
        let n = 0;
        q.socket.write('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nok');
        q.on('data', (d) => (n += d.length)).on('end', () => { console.log('upload', n); server.closeAllConnections(); server.close(); clearInterval(hold); });
        q.on('error', (e) => { console.log('upload', e.code); server.close(); clearInterval(hold); });
      }).listen(0, () => {
        const q = http.request({ port: server.address().port, method: 'POST', agent: new http.Agent({ keepAlive: true }) }, (m) => m.resume());
        q.on('error', () => {});
        q.write('abc'); setTimeout(() => q.write('def'), 20); setTimeout(() => q.end('ghi'), 40);
      });
    })();
  `,
};

export default c;
