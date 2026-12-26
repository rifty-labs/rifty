/**
 * The socket owns a connection's end: `res.destroy()` and `req.destroy()` go through it, nothing is
 * read or written after it, whatever is left of the exchange. A connection starts the same way for a
 * request and an upgrade, and a program's exception while it starts does not strand it.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    const listen = (server, port = 0) => new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server.address().port)));
    const count = (server) => new Promise((ok) => server.getConnections((e, n) => ok(n)));
    const uncaught = (e) => console.log('uncaught', e.message);
    // The runner's cases share a process: an earlier one's listener would answer too.
    process.removeAllListeners('uncaughtException').on('uncaughtException', uncaught);
    const upload = (port, p) => http.request({ port, host: '127.0.0.1', method: 'POST', agent: false }, (res) => {
      const body = [];
      res.on('data', (d) => body.push(d)).on('error', () => {}).on('end', () => p('reply ' + res.statusCode + ' ' + Buffer.concat(body).toString('hex')));
    }).on('error', (e) => p('client ' + e.code));
    const run = async (name, { options, setup, handler, client }) => {
      const log = [];
      const p = (x) => log.push(x);
      const server = http.createServer({ connectionsCheckingInterval: 20, ...options }, (req, res) => handler?.(req, res, p, server));
      setup?.(server, p);
      const arrived = new Promise((ok) => server.once('connection', () => setTimeout(ok, 50)));
      const served = new Promise((ok) => server.once('connection', (socket) => socket.on('close', ok)));
      const port = await listen(server);
      const req = client ? await client(port, p, arrived) : upload(port, p);
      // The server ends these itself: both ends have said all they say at their 'close'.
      if (!client) await Promise.all([served, new Promise((ok) => req.end().on('close', ok))]);
      p('open ' + (await count(server)));
      req.destroy();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      console.log(name, '|', log.join(', '));
    };
    const heard = (server, p) => server.on('clientError', (e) => p('clientError ' + (e.code ?? e.message)));
    const half = (ms) => async (port, p, arrived) => { const req = upload(port, p); req.write('half'); await arrived; await wait(ms); return req; };
    (async () => {
      const hold = setInterval(() => {}, 1000);
      for (const which of ['req', 'res'])
        await run(which + '.destroy(err)', { setup: heard, handler: (req, res, p) => {
          const socket = req.socket;
          req.on('error', () => {});
          (which === 'req' ? req : res).destroy(new Error('broken'));
          p('socket ' + socket.destroyed);
        } });
      await run('write callback after destroy', { handler: (req, res, p) => { res.write('x', (e) => p('cb ' + e?.code)); req.socket.destroy(); } });
      // Fastify's default clientError handler, after its hook answered 401 early.
      await run('early reply, stalled upload, raw clientError reply', {
        options: { requestTimeout: 80, headersTimeout: 60 },
        setup: (server, p) => server.on('clientError', (e, socket) => {
          p(e.code + ' ' + socket.writable);
          if (socket.writable) socket.write('HTTP/1.1 400 Bad Request\\r\\nContent-Length: 0\\r\\n\\r\\n');
          socket.destroy(e);
        }),
        handler: (req, res) => { res.statusCode = 401; res.end('denied'); },
        client: async (port, p, arrived) => {
          const agent = new http.Agent({ keepAlive: true });
          const req = http.request({ port, host: '127.0.0.1', method: 'POST', agent }, (res) => { p('reply ' + res.statusCode); res.resume(); }).on('error', () => {});
          req.write('half');
          await arrived;
          await wait(400);
          return req;
        },
      });
      await run('upload after closeAllConnections', {
        handler: (req, res, p, server) => {
          req.on('data', (d) => p('data ' + d + ' ' + req.socket.destroyed)).on('end', () => p('end'));
          req.socket.on('close', () => p('closed'));
          res.end('no');
          setTimeout(() => server.closeAllConnections(), 60);
        },
        client: async (port, p, arrived) => {
          const req = http.request({ port, host: '127.0.0.1', method: 'POST', agent: new http.Agent({ keepAlive: true }) }, (res) => { p('reply'); res.resume(); }).on('error', () => {});
          req.write('first');
          await arrived;
          await wait(150);
          req.end('second');
          await wait(50);
          return req;
        },
      });
      await run('requestTimeout set below headersTimeout', { setup: (server) => { server.requestTimeout = 60; }, handler: (req) => req.resume(), client: half(300) });
      await run('requestTimeout set', { setup: (server) => { server.requestTimeout = 60; server.headersTimeout = 40; }, handler: (req) => req.resume(), client: half(300) });
      await run('raw reply keeps its bytes', { handler: (req) => {
        req.socket.write('HTTP/1.1 400 Bad Request\\r\\nContent-Length: 2\\r\\n\\r\\n');
        req.socket.end(Buffer.from([255, 128]));
      } });
      class Broken extends http.IncomingMessage { constructor(socket) { super(socket); throw new Error('constructor'); } }
      await run('connection listener destroys', { setup: (server) => server.on('connection', (socket) => socket.destroy()), handler: (req, res, p) => p('request') });
      for (const [name, how] of [
        ['message constructor throws', { options: { IncomingMessage: Broken } }],
        ['connection listener throws', { setup: (server) => server.on('connection', () => { throw new Error('listener'); }) }],
      ]) {
        const server = http.createServer(how.options ?? {}, () => {});
        const connected = new Promise((ok) => server.once('connection', () => setTimeout(ok, 50)));
        how.setup?.(server);
        const port = await listen(server);
        const req = http.get({ port, host: '127.0.0.1', agent: false });
        const failed = new Promise((ok) => req.on('error', (e) => ok(console.log(name, e.code))));
        await connected;
        req.destroy();
        await failed;
        await new Promise((ok) => server.close(ok));
        console.log(name, 'closed');
      }

      const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
      const upgrading = http.createServer().on('connection', (socket) => { socket.marker = 'connected'; });
      upgrading.on('upgrade', (req, socket) => {
        console.log('upgrade', socket.marker, socket.server === upgrading);
        socket.destroy();
      });
      const port = await listen(upgrading);
      await new Promise((ok) => http.get({ port, host: '127.0.0.1', headers, agent: false }).on('error', (e) => ok(console.log('refused', e.code))));
      await new Promise((ok) => upgrading.close(ok));

      const named = (name) => http.createServer((req, res) => res.end(name));
      const get = (server) => new Promise((ok) => http.get({ port: server.address().port, host: '127.0.0.1', agent: false }, (res) => res.on('data', (d) => ok(String(d)))).on('error', (e) => ok(e.code)));
      // A port by number beside a port 0. The number is one the system just gave: a fixed one may be
      // some outgoing connection's. Another program can still take it first: then the next one.
      let fixed, any;
      for (let taken = true; taken; ) {
        const last = named('last');
        const port = await listen(last);
        await new Promise((ok) => last.close(ok));
        [fixed, any] = [named('fixed'), named('any')];
        const bound = new Promise((ok) => {
          fixed.on('error', (e) => { if (e.code !== 'EADDRINUSE') throw e; ok(false); });
          fixed.listen(port, '127.0.0.1', () => ok(true));
        });
        taken = !(await Promise.all([bound, listen(any)]))[0];
        if (taken) await new Promise((ok) => any.close(ok));
      }
      console.log(fixed.address().port !== any.address().port, await get(fixed), await get(any));
      await new Promise((ok) => any.close(ok));
      console.log(await get(fixed));
      fixed.close();
      clearInterval(hold);
      process.off('uncaughtException', uncaught);
    })();
  `,
};

export default c;
