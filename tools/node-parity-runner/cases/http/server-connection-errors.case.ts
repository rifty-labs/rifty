/**
 * A connection the program ends itself: replies after `socket.destroy()` go nowhere, its error is the
 * server's `'clientError'` once, bytes written to the socket before a response are the reply
 * (Fastify's and Node's documented `clientError` handlers), and a throwing handler is uncaught.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const options = { requestTimeout: 120, headersTimeout: 100, connectionsCheckingInterval: 40 };
    const uncaught = (e) => console.log('uncaught', e.message);
    // The runner's cases share a process: an earlier one's listener would answer too.
    process.removeAllListeners('uncaughtException').on('uncaughtException', uncaught);
    const run = async (name, handler, { clientError, upload, agent = false, wait = 0 } = {}) => {
      const log = [];
      const p = (x) => log.push(x);
      const server = http.createServer(options, (req, res) => handler(req, res, p, server));
      if (clientError) server.on('clientError', (e, socket) => clientError(e, socket, p));
      await new Promise((ok) => server.listen(0, ok));
      let req;
      const reply = await new Promise((ok) => {
        req = http.request({ port: server.address().port, agent, method: upload ? 'POST' : 'GET' }, (res) => {
          let n = 0;
          res.on('data', (d) => (n += d.length)).on('error', () => {});
          res.on('close', () => ok([res.statusCode, res.statusMessage, res.headers['x-a'], n].join(' ')));
        });
        req.on('error', (e) => ok(e.code));
        if (upload) req.write('half'); else req.end();
      });
      await new Promise((ok) => setTimeout(ok, wait));
      const open = await new Promise((ok) => server.getConnections((e, n) => ok(n)));
      if (wait) p('open ' + open);
      req.destroy();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      console.log(name, '->', reply, '|', log.join(', '));
    };
    (async () => {
      const hold = setInterval(() => {}, 1000);
      await run('destroy, end', (req, res) => { req.socket.destroy(); res.end('ok'); });
      await run('closeAllConnections, end', (req, res, p, s) => { s.closeAllConnections(); res.end('ok'); });
      await run('write, destroy, write', (req, res, p) => { res.write('a'); req.socket.destroy(); p(res.write('b')); res.end(); });
      await run('end, destroy', (req, res) => { res.end('ok'); req.socket.destroy(); });
      await run('destroy(err)', (req, res, p) => req.socket.destroy(new Error('bye')));
      await run('destroy(err) heard', (req) => req.socket.destroy(new Error('bye')), { clientError: (e, s, p) => p(e.message + ' ' + s.destroyed) });
      await run('clientError once', () => {}, { upload: true, clientError: (e, s, p) => { p(e.code + ' ' + s.writable); setTimeout(() => s.destroy(), 200); } });
      await run('clientError end', () => {}, { upload: true, clientError: (e, s) => { if (s.writable) s.end('HTTP/1.1 400 Not You\\r\\nX-A: 1\\r\\nContent-Length: 3\\r\\n\\r\\nbad'); } });
      await run('clientError write, destroy', () => {}, { upload: true, clientError: (e, s) => { if (s.writable) s.write('HTTP/1.1 408 Request Timeout\\r\\nContent-Length: 0\\r\\n\\r\\n'); s.destroy(e); } });
      await run('answered early, upload stalls', (req, res) => res.end('ok'), {
        upload: true, wait: 400, agent: new http.Agent({ keepAlive: true }), clientError: (e, s, p) => { p(e.code); s.destroy(); },
      });
      await run('raw reply', (req) => { req.socket.write('HTTP/1.1 201 Created\\r\\nContent-Length: 2\\r\\n\\r\\n'); req.socket.end('hi'); });
      await run('socket.end()', (req) => req.socket.end());
      await run('socket.end() after a long reply', (req, res) => { res.on('finish', () => req.socket.end()); res.end('x'.repeat(200000)); });
      await run('handler throws, answers later', (req, res) => { setTimeout(() => res.end('late'), 10); throw new Error('boom'); });

      const framed = net.createServer((socket) => socket.end('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nok'));
      framed.maxConnections = 0;
      framed.on('drop', () => console.log('net drop'));
      await new Promise((ok) => framed.listen(0, ok));
      await new Promise((ok) => http.get({ port: framed.address().port, agent: false }, (r) => { console.log(r.statusCode); r.resume(); ok(); }).on('error', (e) => ok(console.log(e.code))));
      await new Promise((ok) => framed.close(ok));

      const throwing = net.createServer((socket) => {
        socket.on('data', () => socket.end('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\n\\r\\nok'));
        throw new Error('net boom');
      });
      await new Promise((ok) => throwing.listen(0, ok));
      await new Promise((ok) => http.get({ port: throwing.address().port, agent: false }, (r) => { console.log('net', r.statusCode); r.resume(); ok(); }).on('error', (e) => ok(console.log(e.code))));
      await new Promise((ok) => throwing.close(ok));

      const make = (name) => http.createServer((req, res) => res.end(name)).on('error', (e) => console.log(name, e.code));
      const get = () => new Promise((ok) => http.get({ port: 44517, agent: false }, (r) => r.on('data', (d) => ok(String(d)))).on('error', (e) => ok(e.code)));
      make('closed at once').listen(44517).close();
      const [a, b] = [make('A').listen(44517, () => console.log('A listening')), make('B').listen(44517)];
      console.log(await get(), a.listening, b.listening);
      b.close();
      console.log(await get());
      await new Promise((ok) => a.close(ok));
      clearInterval(hold);
      process.off('uncaughtException', uncaught);
    })();
  `,
};

export default c;
