/**
 * One rule for a server's connection: it is open until its request is read and its reply is out, or
 * until it is destroyed, whoever asks: the response after `end`, the request after the response
 * closed, a client that has all it wanted. What a program throws on the way is uncaught.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 20_000,
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    let heard = () => {};
    const uncaught = (e) => { console.log('uncaught', e.code ?? e.message); heard(); };
    const nextUncaught = () => Promise.race([new Promise((ok) => (heard = ok)), wait(3000)]);
    // The runner's cases share a process: an earlier one's listener would answer too.
    process.removeAllListeners('uncaughtException').on('uncaughtException', uncaught);
    const run = async (name, handler, { options, setup, method = 'GET', body, keepAlive = false, ms = 60 } = {}) => {
      const log = [];
      const p = (x) => log.push(x);
      const server = http.createServer({ connectionsCheckingInterval: 20, ...options }, (req, res) => handler(req, res, p));
      server.on('clientError', (e, socket) => {
        // Node's parser on a request cut in half; rifty has none (declared).
        if (e.code !== 'HPE_INVALID_EOF_STATE') p('clientError ' + (e.code ?? e.message));
        if (!setup) socket.destroy();
      });
      setup?.(server, p);
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
      const failed = [];
      // The wait counts from the client's own end, however slow the machine.
      let over;
      const client = new Promise((ok) => (over = ok));
      const fail = () => { failed.push(1); over(); };
      const req = http.request({ port: server.address().port, host: '127.0.0.1', method, agent: new http.Agent({ keepAlive }) }, (res) => {
        p('reply ' + res.statusCode);
        let text = '';
        res.on('data', (d) => (text += d)).on('end', () => { p('end ' + text); over(); }).on('error', fail);
      }).on('error', fail);
      if (body) req.write(body); else req.end();
      await Promise.race([client, wait(3000)]);
      await wait(ms);
      p('failed ' + (failed.length > 0));
      p('open ' + (await new Promise((ok) => server.getConnections((e, n) => ok(n)))));
      req.destroy();
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      console.log(name, '|', log.join(', '));
    };
    const quiet = (req) => req.on('error', () => {});
    const stalled = { method: 'POST', body: 'half', keepAlive: true };
    (async () => {
      const hold = setInterval(() => {}, 1000);
      for (const which of ['req', 'res']) for (const error of [undefined, new Error('cut')]) {
        const label = which + '.destroy(' + (error ? 'err' : '') + ')';
        await run('end, ' + label, (req, res, p) => {
          const { socket } = req;
          quiet(req);
          res.end('early');
          (which === 'req' ? req : res).destroy(error);
          p('socket ' + socket.destroyed);
          socket.on('close', () => p('closed'));
        }, stalled);
        await run('response closed, ' + label, (req, res, p) => {
          const { socket } = req;
          quiet(req);
          res.on('close', () => setTimeout(() => {
            (which === 'req' ? req : res).destroy(error);
            p('socket ' + socket.destroyed);
          }, 10));
          res.end('early');
        }, stalled);
      }
      await run('the end of a request after its response', (req, res, p) => {
        for (const [name, of] of [['request', req], ['socket', req.socket]])
          of.on('error', () => p(name + ' error')).on('close', () => p(name + ' closed'));
        res.on('close', () => setTimeout(() => req.destroy(new Error('cut')), 10));
        res.end('early');
      }, stalled);
      await run('end, socket.end()', (req, res, p) => {
        const { socket } = req;
        quiet(req);
        res.end('early');
        socket.end();
      }, stalled);
      for (const method of ['HEAD', 'GET'])
        await run(method + ' without a body, never ended', (req, res, p) => {
          res.on('close', () => p('response closed ' + res.writableEnded));
          if (method === 'GET') res.statusCode = 204;
          res.flushHeaders();
        }, { method, ms: 100 });
      await run('a raw reply after the response started', (req, res, p) => { quiet(req); req.pipe(res); }, {
        ...stalled, ms: 400, options: { requestTimeout: 80, headersTimeout: 60 },
        setup: (server) => server.on('clientError', (e, socket) => {
          if (socket.writable) socket.write('HTTP/1.1 408 Request Timeout\\r\\nContent-Length: 0\\r\\n\\r\\n');
          socket.destroy(e);
        }),
      });
      await run('the head is activity', (req, res) => {
        setTimeout(() => res.flushHeaders(), 130);
        setTimeout(() => res.end('hello'), 280);
      }, { ms: 400, setup: (server) => server.setTimeout(210) });
      class Slow extends http.ServerResponse {
        constructor(req, options) {
          super(req, options);
          this.once('socket', (socket) => (this.assigned = socket === req.socket));
          this.setTimeout(40, () => this.end('timed out'));
        }
      }
      await run('a response hears its socket', (req, res, p) => p('assigned ' + res.assigned), { options: { ServerResponse: Slow }, ms: 150 });
      await run('a connection listener throws', (req, res) => res.end('served'), {
        setup: (server) => server.on('connection', () => { throw new Error('listener'); }),
      });

      const upgrading = http.createServer().on('connection', () => { throw new Error('upgrade listener'); });
      upgrading.on('upgrade', (req, socket) => { console.log('upgrade'); socket.destroy(); });
      await new Promise((ok) => upgrading.listen(0, '127.0.0.1', ok));
      const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
      await new Promise((ok) => http.get({ port: upgrading.address().port, host: '127.0.0.1', headers, agent: false }).on('error', (e) => ok(console.log(e.code))));
      await new Promise((ok) => upgrading.close(ok));

      const refusing = http.createServer().on('upgrade', (req, socket) => {
        socket.on('error', () => {}).on('close', () => console.log('upgrade socket closed'));
        const res = new http.ServerResponse(req);
        res.assignSocket(socket);
        res.on('close', () => console.log('refusal closed'));
        res.destroy();
      });
      await new Promise((ok) => refusing.listen(0, '127.0.0.1', ok));
      await new Promise((ok) => http.get({ port: refusing.address().port, host: '127.0.0.1', headers, agent: false }).on('error', ok));
      await wait(40);
      await new Promise((ok) => refusing.close(ok));

      const framed = net.createServer((socket) => {
        socket.on('data', () => {}).on('error', () => {}).on('close', () => console.log('net socket closed'));
      });
      await new Promise((ok) => framed.listen(0, '127.0.0.1', ok));
      const req = http.request({ port: framed.address().port, host: '127.0.0.1', method: 'POST', agent: false }).on('error', () => {});
      req.write('half');
      await wait(40);
      req.destroy();
      await wait(40);
      await new Promise((ok) => framed.close(ok));

      const rejected = (e) => console.log('rejected', e.code ?? e.message);
      process.on('unhandledRejection', rejected);
      // Below Linux's outgoing ports (32768…): one of those in TIME-WAIT is taken too.
      const first = http.createServer().listen(23837, '127.0.0.1', () => { throw new Error('listening'); });
      await nextUncaught();
      http.createServer().listen(23837, '127.0.0.1');
      await nextUncaught();
      const [a, b] = [http.createServer(), http.createServer()];
      a.listen(23838, '127.0.0.1');
      b.listen(23838, '127.0.0.1');
      await nextUncaught();
      first.close();
      a.close();
      process.off('unhandledRejection', rejected);
      clearInterval(hold);
      process.off('uncaughtException', uncaught);
    })();
  `,
};

export default c;
