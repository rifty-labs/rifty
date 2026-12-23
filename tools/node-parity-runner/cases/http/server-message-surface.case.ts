/**
 * What handlers read off the request and response beside headers and body: `req.connection`/`client`,
 * `res.socket`/`connection`/`req`/`finished`, HTTP version numbers, `statusMessage` before and after
 * the head (koa answers a 404 with it), `setHeaders`; and `new http.IncomingMessage(socket)`
 * as serverless adapters build it.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      const out = [];
      const p = (...a) => out.push(a.join(' '));
      p('same socket', req.connection === req.socket, req.client === req.socket, res.socket === req.socket, res.connection === req.socket);
      p('peer', req.connection.remoteAddress.endsWith('127.0.0.1'), typeof req.connection.remotePort, req.connection.encrypted, req.connection.server === server);
      p('version', req.httpVersion, req.httpVersionMajor, req.httpVersionMinor);
      p('request', req.upgrade, req.aborted, req.complete);
      p('res', res.req === req, res.finished, res.statusMessage, res.statusCode);
      p('socket calls', req.socket.setNoDelay(true) === req.socket, req.socket.setKeepAlive(true, 1) === req.socket, req.socket.ref() === req.socket, req.socket.unref() === req.socket);
      res.setHeaders(new Map([['x-one', '1'], ['x-two', ['a', 'b']]]));
      p('setHeaders', res.getHeader('x-one'), JSON.stringify(res.getHeader('x-two')));
      res.statusCode = 404;
      res.on('finish', () => console.log('finish', res.finished, res.statusMessage, res.socket, res.connection));
      res.write(out.join('\\n'));
      res.end();
    });
    server.listen(0, () => {
      http.get({ host: '127.0.0.1', port: server.address().port, agent: false }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c)).on('end', () => {
          console.log(res.statusCode, res.statusMessage);
          console.log(body);
          const socket = { remoteAddress: '1.2.3.4', readable: false, destroy() {}, end() {} };
          const req = new http.IncomingMessage(socket);
          console.log('built', req.socket === socket, req.connection.remoteAddress, req.method, JSON.stringify(req.url), JSON.stringify(req.headers), req.httpVersion);
          Object.assign(req, { method: 'POST', url: '/x', headers: { a: 'b' }, complete: true });
          req.push('body'); req.push(null);
          let got = '';
          req.on('data', (c) => (got += c)).on('end', () => console.log('read', got, req.headers.a, req.url));
          const reply = new http.ServerResponse({ method: 'HEAD', httpVersionMajor: 1, httpVersionMinor: 1 });
          console.log('reply', reply.socket, reply.statusCode, reply.headersSent, reply.req.method);
        });
      });
    });
  `,
};

export default c;
