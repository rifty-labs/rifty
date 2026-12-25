/**
 * The handler of `createServer` is an ordinary `'request'` listener and the server an ordinary
 * emitter: socket.io/engine.io/ws list, remove and re-add listeners around their own. Constructor
 * forms: `http.Server(app)` without `new` (socket.io's own docs), `util.inherits`, `class`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const util = require('node:util');
    const get = (server) => new Promise((ok, no) => {
      http.get({ port: server.address().port, agent: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c)).on('end', () => ok(res.statusCode + ' ' + body));
      }).on('error', no);
    });
    const up = (server) => new Promise((ok) => server.listen(0, () => ok(server)));
    (async () => {
      const app = (req, res) => res.end('app');
      const server = http.createServer(app);
      console.log('listed', server.listeners('request')[0] === app, server.listenerCount('request'), server.eventNames().includes('request'));
      console.log('chain', server instanceof http.Server, server instanceof net.Server, server.constructor === http.Server);
      await up(server);
      console.log(await get(server));

      // engine.io attach(): take the listeners over, answer some, pass the rest on.
      const taken = server.listeners('request').slice(0);
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        if (req.url === '/mine') return res.end('mine');
        for (const l of taken) l.call(server, req, res);
      });
      console.log('wrapped', await get(server));
      server.removeAllListeners('request');
      server.once('request', (req, res) => res.end('once ' + (this === server)));
      server.prependListener('request', function (req, res) { res.setHeader('x', '1'); console.log('first', this === server); });
      console.log(await get(server), server.listenerCount('request'));

      // One dispatch path: a program that overrides emit sees the request.
      const emit = server.emit;
      server.on('request', (req, res) => res.end('late'));
      server.emit = function (name, ...args) {
        if (name === 'request') console.log('emit', args.length);
        return emit.call(this, name, ...args);
      };
      console.log(await get(server));

      const bare = http.Server(app);
      console.log('no new', bare instanceof http.Server, bare.listeners('request')[0] === app);
      function Old(handler) { http.Server.call(this, handler); }
      util.inherits(Old, http.Server);
      class Young extends http.Server { constructor() { super({ keepAliveTimeout: 7 }, app); } }
      for (const s of [bare, new Old(app), new Young(), new http.Server(undefined, app), new http.Server(null, app)]) {
        console.log(s.constructor.name, await get(await up(s)), s.keepAliveTimeout);
      }
      console.log('net', net.Server(() => {}).listenerCount('connection'), net.createServer({}, () => {}) instanceof net.Server);
    })();
  `,
};

export default c;
