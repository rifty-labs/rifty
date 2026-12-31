/**
 * C33: a server of the project answers before the upload's end, without `Connection: close`; a keep-alive agent's
 * request ends in the answer's `'end'` and writes once more from a tick or a promise job. Node: `'finish'` a tick
 * after `end()`, the request is destroyed with it (`responseKeepAlive`), the late write is silent.
 * A guard here: on the Node host a tick and a task are both promise jobs, so main gave this already; the red is
 * Chromium's (`tests/browser-unit/http-early-answer-keep-alive.fault.spec.ts` runs this code against live Node).
 * Busy: 25 ms in the `'end'` handler, 5× the slowest server's 5 ms timer.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: String.raw`
    const http = require('node:http');
    const busy = (ms) => { for (const until = performance.now() + ms; performance.now() < until; ); };
    let log = null;
    process.on('uncaughtException', (e) => log?.push('uncaught ' + (e.code || e.message)));
    const servers = {
      sync: (f) => f(),
      nextTick: (f) => process.nextTick(f),
      setImmediate: (f) => setImmediate(f),
      setTimeout0: (f) => setTimeout(f, 0),
      setTimeout5: (f) => setTimeout(f, 5),
    };
    const code = (e) => (e ? e.code || e.message : 'ok');
    const actions = {
      'end(z)': (req, out) => req.end('z', (e) => out.push('endcb ' + code(e))),
      'write(z)': (req, out) => req.write('z', (e) => out.push('writecb ' + code(e))),
    };
    const froms = { nextTick: (f) => process.nextTick(f), microtask: (f) => queueMicrotask(f) };
    const row = (server, action, from, keep, listener) => new Promise((done) => {
      const out = (log = []);
      const srv = http.createServer((req, res) => servers[server](() => res.writeHead(413).end('no')));
      srv.listen(0, '127.0.0.1', () => {
        const agent = new http.Agent({ keepAlive: true });
        const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
          res.resume().on('end', () => {
            req.end();
            froms[from](() => {
              out.push('A destroyed ' + req.destroyed);
              actions[action](req, out);
            });
            if (keep) busy(25);
          });
        });
        if (listener) req.on('error', (e) => out.push('error ' + code(e)));
        req.on('close', () => setImmediate(() => setImmediate(() => {
          log = null;
          agent.destroy();
          srv.closeAllConnections();
          srv.close(() => done(out.join(', ')));
        })));
        req.write('a');
      });
    });
    (async () => {
      for (const server of Object.keys(servers))
        for (const action of Object.keys(actions))
          for (const from of Object.keys(froms))
            for (const keep of [true, false])
              for (const listener of [true, false]) {
                const key = [server, action, from, keep ? 'busy' : 'idle', listener ? 'listener' : 'nolistener'].join('|');
                console.log(key + ': ' + (await row(server, action, from, keep, listener)));
              }
    })();
  `,
};
export default c;
