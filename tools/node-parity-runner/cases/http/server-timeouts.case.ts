/**
 * Server timeouts and connections as a client sees them: `server.setTimeout`/`timeout` with and without
 * a listener, `req.setTimeout`, `res.setTimeout`, `requestTimeout` (408 on a stalled upload),
 * `closeAllConnections`, `req.socket.destroy()`, `'connection'`, and `close` waiting for a reply in flight.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const run = async (name, options, handler, setup = () => {}, client = (req) => req.end()) => {
      const log = [];
      const p = (x) => log.push(x);
      const server = http.createServer(options, (req, res) => handler(req, res, p, server));
      await new Promise((ok) => server.listen(0, ok));
      setup(server, p);
      const reply = await new Promise((ok) => {
        const req = http.request({ port: server.address().port, agent: false, method: client.length > 1 ? 'POST' : 'GET' }, (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => ok(res.statusCode + ' ' + res.statusMessage + ' ' + JSON.stringify(body)));
          res.on('error', (e) => ok('body ' + e.code));
        });
        req.on('error', (e) => ok(e.code + ' ' + e.message));
        client(req, p);
      });
      await new Promise((ok) => setTimeout(ok, 30));
      await new Promise((ok) => server.close(ok));
      console.log(name, '->', reply, '|', log.join(', '));
    };
    const watch = (req, res, p) => {
      req.on('aborted', () => p('aborted')).on('error', (e) => p('req error ' + e.code)).on('close', () => p('req close'));
      res.on('close', () => p('res close ended=' + res.writableEnded));
      req.socket.on('close', () => p('socket close'));
    };
    (async () => {
      const hold = setInterval(() => {}, 1000); // The runner's drain does not count an open connection.
      await run('server.timeout, nobody listens', {}, watch, (s) => s.setTimeout(40));
      await run('server.setTimeout(ms, cb)', {}, (req, res, p, s) => { s.reply = res; }, (s, p) => s.setTimeout(40, (socket) => {
        p('cb destroyed=' + socket.destroyed + ' timeout=' + socket.timeout); socket.setTimeout(0); s.reply.end('late');
      }));
      await run('server.timeout re-armed by writes', {}, (req, res) => {
        let n = 0; const t = setInterval(() => { res.write('x'); if (++n === 6) { clearInterval(t); res.end(); } }, 30);
      }, (s) => s.setTimeout(100));
      await run('req.setTimeout', {}, (req, res, p) => {
        req.resume(); console.log('returns req', req.setTimeout(30, () => p('req cb')) === req);
        res.on('timeout', () => { p('res timeout'); res.end('done'); });
      });
      await run('res.setTimeout', {}, (req, res, p) => {
        console.log('returns res', res.setTimeout(30, (socket) => { p('res cb ' + (socket === req.socket)); res.statusCode = 503; res.end('slow'); }) === res);
      });
      await run('requestTimeout', { requestTimeout: 60, headersTimeout: 50, connectionsCheckingInterval: 20 }, (req, res, p) => {
        req.on('error', (e) => p('req error ' + e.code)).on('aborted', () => p('aborted')); req.resume();
      }, () => {}, (req, p) => { req.write('half'); });
      await run('requestTimeout spares a complete request', { requestTimeout: 40, headersTimeout: 30, connectionsCheckingInterval: 10 }, (req, res) => {
        req.resume(); setTimeout(() => res.end('fine'), 120);
      });
      await run('requestTimeout with clientError', { requestTimeout: 60, headersTimeout: 50, connectionsCheckingInterval: 20 }, (req) => {
        req.on('error', () => {}); req.resume();
      }, (s, p) => s.on('clientError', (err, socket) => { p(err.code + ' ' + err.message); socket.destroy(); }), (req, p) => { req.write('half'); });
      await run('closeAllConnections', {}, (req, res, p, s) => { watch(req, res, p); setTimeout(() => s.closeAllConnections(), 10); });
      await run('closeIdleConnections spares a busy one', {}, (req, res, p, s) => { s.closeIdleConnections(); setTimeout(() => res.end('kept'), 20); });
      await run('req.socket.destroy()', {}, (req, res, p) => { watch(req, res, p); req.socket.destroy(); p('destroyed ' + req.socket.destroyed + ' ' + res.destroyed); });
      await run('connection', {}, (req, res, p) => { p('request'); res.end('ok'); }, (s, p) => s.on('connection', (socket) => {
        p('connection ' + (socket.server === s)); socket.on('close', () => p('closed'));
      }));
      await run('destroyed at connection', {}, (req, res, p) => p('request'), (s, p) => s.on('connection', (socket) => socket.destroy()));
      await run('maxConnections', {}, (req, res, p) => p('request'), (s, p) => { s.maxConnections = 0; s.on('drop', (d) => p('drop ' + Object.keys(d).sort())); });
      await run('close waits', {}, (req, res, p, s) => {
        s.getConnections((e, n) => p('connections ' + n));
        s.close(() => p('closed')); p('listening ' + s.listening);
        setTimeout(() => { p('reply'); res.end('in flight'); }, 40);
      });
      clearInterval(hold);
    })();
  `,
};

export default c;
