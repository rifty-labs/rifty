/** `flushHeaders()` puts the head on the wire at once, before the connection ends in the same turn; a first write goes with it. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    (async () => {
    const roads = {
      'flush destroy': (res) => { res.writeHead(200); res.flushHeaders(); res.destroy(); },
      'writeHead destroy': (res) => { res.writeHead(200); res.destroy(); },
      'write destroy': (res) => { res.write('x'); res.destroy(); },
      'flush write destroy': (res) => { res.flushHeaders(); res.write('x'); res.destroy(); },
      'flush socket.destroy': (res) => { res.flushHeaders(); res.socket.destroy(); },
      'flush length write destroy': (res) => { res.writeHead(200, { 'content-length': 3 }); res.flushHeaders(); res.write('x'); res.destroy(); },
      'flush end destroy': (res) => { res.flushHeaders(); res.end('abc'); res.destroy(); },
      'end destroy': (res) => { res.end('abc'); res.destroy(); },
      'write flush destroy': (res) => { res.write('x'); res.flushHeaders(); res.destroy(); },
      'flush req.destroy': (res, req) => { res.flushHeaders(); req.destroy(); },
    };
    const server = http.createServer((req, res) => roads[decodeURI(req.url.slice(1))](res, req)).listen(0);
    await new Promise((r) => server.once('listening', r));
    for (const road of Object.keys(roads)) {
      const said = [];
      for (let i = 0; i < 3; i++) said.push(await new Promise((done) => {
        const log = [];
        const req = http.get({ port: server.address().port, path: '/' + encodeURI(road), agent: false }, (res) => {
          log.push(res.statusCode);
          res.on('data', (d) => log.push(String(d))).on('error', (e) => log.push(e.code)).on('end', () => log.push('end')).on('close', () => done(log.join(' ')));
        });
        req.on('error', (e) => { log.push('req ' + e.code); done(log.join(' ')); });
      }));
      console.log(road + ':', [...new Set(said)].join(' | '));
    }
    server.close();
    })();
  `,
};

export default c;
