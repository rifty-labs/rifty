import type { ParityCase } from '../../src/types.ts';

/** `'checkContinue'` and `'checkExpectation'`: the program answers an `Expect` itself. */
export default {
  kind: 'http',
  code: `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      console.log('request', req.url);
      req.resume().on('end', () => res.end('by request'));
    });
    server.on('checkContinue', (req, res) => {
      console.log('checkContinue', req.url, req.headers.expect);
      if (req.url === '/refused') return res.writeHead(413, { Connection: 'close' }).end('too large');
      if (req.url === '/passed') {
        res.writeContinue();
        return server.emit('request', req, res);
      }
      let body = '';
      // Its callback and the client's event are two ends: Node orders them by its sockets.
      res.writeContinue(() => { body += 'told '; });
      req.on('data', (part) => { body += part; }).on('end', () => res.end('got ' + body));
    });
    server.on('checkExpectation', (req, res) => {
      console.log('checkExpectation', req.url, req.headers.expect);
      req.resume().on('end', () => res.end('by expectation'));
    });
    server.listen(0, async () => {
      const { port } = server.address();
      for (const [path, expect] of [
        ['/taken', '100-continue'], ['/refused', '100-continue'], ['/passed', '100-continue'], ['/other', 'tea'],
      ])
        await new Promise((resolve) => {
          const headers = { Expect: expect, 'Content-Length': 4 };
          const req = http.request({ port, path, method: 'POST', headers, agent: false }, (res) => {
            let text = '';
            res.setEncoding('utf8').on('data', (part) => { text += part; }).on('end', () => {
              console.log(res.statusCode, text);
              req.destroy();
              resolve();
            });
          });
          req.on('error', (error) => console.log(error.code));
          req.on('continue', () => { console.log('continue'); req.end('body'); });
          if (expect === 'tea') req.end('body');
          else req.flushHeaders();
        });
      server.close(() => console.log('closed'));
    });
  `,
} satisfies ParityCase;
