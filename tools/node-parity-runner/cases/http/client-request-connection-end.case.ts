/**
 * How a client request's connection ends: a failed connection (one `'error'`,
 * `destroyed` after it, a later signal abort and `destroy()` are silent) and a
 * connection not kept alive (`Connection: close`, `agent: false`: the response
 * keeps its socket, which closes after the body). The keep-alive default:
 * `client-incoming-message-shape`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    process.on('uncaughtException', (x) => console.log('UNCAUGHT', x.code, x.message));
    const server = http.createServer((req, res) => {
      if (req.url === '/close') {
        res.setHeader('connection', 'close');
        res.end('ok');
        return;
      }
      req.resume();
      req.on('end', () => res.end('ok'));
    });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const closed = (emitter) => new Promise((ok) => emitter.on('close', ok));
    // Once a row is printed, an event too many is printed however late it comes.
    const late = (ev) => (ev.push = (what) => console.log('late:', what));
    server.listen(0, async () => {
      const port = server.address().port;

      const forwarded = new Promise((done) => {
        const ev = [];
        const req = http.get({ host: '127.0.0.1', port: 1 });
        req.on('error', (x) => {
          ev.push('error ' + x.code);
          req.destroy(x);
        });
        closed(req).then(() => wait(10)).then(() => {
          done('errors=' + ev.length + ' destroyed=' + req.destroyed);
          late(ev);
        });
      });

      await new Promise((done) => {
        const ac = new AbortController();
        const ev = [];
        const req = http.get({ host: '127.0.0.1', port: 1, signal: ac.signal });
        req.on('error', (x) => {
          ev.push(x.code + ' destroyed=' + req.destroyed);
        });
        closed(req).then(async () => {
          ev.push('later destroyed=' + req.destroyed);
          ac.abort();
          req.destroy();
          await wait(10);
          console.log('refused', ev.join(', '), 'destroyed=' + req.destroyed);
          late(ev);
          done();
        });
      });

      console.log('refused, error forwarded to destroy(err):', await forwarded);

      for (const [name, opts] of [['connection: close', { path: '/close' }], ['agent: false', { path: '/', agent: false }]]) {
        await new Promise((done) => {
          const req = http.get({ port, ...opts }, (res) => {
            const s = res.socket;
            const ended = Promise.all([closed(req), closed(s)]);
            res.resume();
            res.on('end', () => {
              console.log(name, 'end: socketNull=' + (res.socket === null) + ' reqDestroyed=' + req.destroyed + ' socketWritable=' + s.writable);
              ended.then(() => {
                console.log(name, 'later: socketNull=' + (res.socket === null) + ' reqDestroyed=' + req.destroyed + ' socketDestroyed=' + s.destroyed + ' socketWritable=' + s.writable);
                done();
              });
            });
          });
        });
      }

      await wait(10);
      server.close();
    });
  `,
};

export default c;
