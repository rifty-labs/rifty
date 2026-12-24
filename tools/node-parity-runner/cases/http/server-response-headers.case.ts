/**
 * Outgoing headers of a server's response: names, values and the reason are checked where they are
 * given (Express answers 500 on a bad one), automatic framing a program removes stays out, stored
 * arrays are Node's, `highWaterMark` reaches the request, its socket and the response.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const e = (f) => { try { f(); return 'ok'; } catch (x) { return x.name + ' ' + x.code + ' ' + x.message; } };
    const server = http.createServer({ highWaterMark: 1024 }, (req, res) => {
      const routes = {
        '/checks'() {
          for (const [n, v] of [['X-A', undefined], ['X-A', 'a\\nb'], ['X-A', 'отчёт'], ['bad name', 'x'], ['', 'x'], [undefined, 'x'], ['X-N', 5], ['X-Null', null], ['X-L', ['a', 'b']]])
            console.log(JSON.stringify([n, v]), e(() => res.setHeader(n, v)), '/', e(() => res.appendHeader(n, v)));
          console.log(e(() => res.getHeader(1)), e(() => res.hasHeader(1)), e(() => res.removeHeader(1)));
          console.log(res.getHeaderNames(), res.getRawHeaderNames());
          for (const args of [[200, 'bad\\nreason'], [200, 'ok', { 'bad name': 'x' }], [200, 'ok', { x: 'a\\nb' }]])
            console.log(JSON.stringify(args), e(() => res.writeHead(...args)), res.headersSent);
          res.statusMessage = undefined;
          res.end('recovered');
        },
        '/write-head-alone'() {
          console.log(e(() => res.writeHead(200, { 'bad name': 'x' })), e(() => res.writeHead(200, ['x', 'a\\nb'])), res.headersSent);
          res.end('recovered');
        },
        '/no-length'() { res.removeHeader('Content-Length'); res.end('ok'); },
        '/no-chunked'() { res.removeHeader('Transfer-Encoding'); res.write('ok'); res.end(); },
        '/replaced-length'() { res.setHeader('Content-Length', 5); res.removeHeader('content-length'); res.end('ok'); },
        '/array'() {
          res.setHeader('x-b', '1'); res.appendHeader('x-b', '2');
          const held = res.getHeader('x-b');
          res.appendHeader('x-b', '3');
          console.log(held);
          res.end('ok');
        },
        '/marks'() {
          console.log(server.highWaterMark, req.readableHighWaterMark, req.socket.readableHighWaterMark, req.socket.writableHighWaterMark, res.writableHighWaterMark);
          res.end('ok');
        },
      };
      routes[req.url]();
    });
    server.listen(0, async () => {
      for (const path of ['/checks', '/write-head-alone', '/no-length', '/no-chunked', '/replaced-length', '/array', '/marks'])
        await new Promise((ok) => http.get({ port: server.address().port, path, agent: false }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => ok(console.log(path, res.statusCode, res.statusMessage, res.headers['content-length'], res.headers['transfer-encoding'], res.headers['x-b'], body)));
        }));
      server.close();
    });
  `,
};

export default c;
