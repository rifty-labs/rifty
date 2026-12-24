/**
 * A response that completes before the request does (a server answering an
 * upload early: 413, 401). Under the
 * keep-alive agent the request stays usable until its own `'finish'`; not kept
 * alive, its unsent body ends with the connection. (A connection lost mid-body:
 * `client.test.ts`; rifty's server cannot drop one.)
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    process.on('uncaughtException', (x) => console.log('UNCAUGHT', x.code, x.message));
    const errText = (x) => 'error ' + x.code + ' ' + x.message;
    const seen = [];
    const server = http.createServer((req, res) => {
      res.statusCode = 413;
      res.end();
      req.on('data', (d) => seen.push(String(d)));
      req.on('error', (x) => seen.push('server ' + errText(x)));
    });
    server.listen(0, async () => {
      const port = server.address().port;

      for (const [name, agent] of [['keep-alive', undefined], ['agent: false', false]]) {
        await new Promise((done) => {
          const ev = [];
          const req = http.request({ port, method: 'PUT', path: '/early', agent });
          req.on('error', (x) => ev.push('req ' + errText(x)));
          req.on('finish', () => ev.push('finish'));
          // Each step waits for the event that decides it, not a clock: the
          // second write lands once the response has closed (keep-alive) or the
          // request has (\`agent: false\`); the line prints a turn later, so a
          // late callback still shows.
          const print = () =>
            setImmediate(() => {
              console.log('early response', name, ev.join(', '), 'destroyed=' + req.destroyed);
              done();
            });
          const second = () => {
            const cb = (x) => {
              ev.push('write2-cb ' + (x && x.code));
              if (agent === false) print();
            };
            ev.push('write2 ' + req.write('b', cb));
            req.end(() => ev.push('end-cb'));
          };
          req.on('response', (res) => {
            ev.push('response ' + res.statusCode);
            res.resume();
            res.on('end', () => ev.push('end destroyed=' + req.destroyed));
            if (agent !== false) res.on('close', second);
          });
          req.on('close', agent === false ? second : print);
          req.write('a', (x) => ev.push('write1-cb ' + (x && x.code)));
        });
      }

      server.close();
    });
  `,
};

export default c;
