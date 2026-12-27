import type { ParityCase } from '../../src/types.ts';

/** `_implicitHeader` renders the head: an agent puts its own in place to add a header last (http-cookie-agent). */
export default {
  kind: 'http',
  code: `
    const http = require('node:http');
    class CookieAgent extends http.Agent {
      addRequest(req, options) {
        const render = req._implicitHeader.bind(req);
        req._implicitHeader = () => {
          console.log('render', req.getHeader('x-a'), req.headersSent);
          req.setHeader('Cookie', 'sid=1');
          render();
        };
        super.addRequest(req, options);
      }
    }
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (part) => { body += part; }).on('end', () => res.end([req.method, req.headers.cookie, req.headers['x-a'], body].join()));
    });
    server.listen(0, async () => {
      const agent = new CookieAgent();
      const { port } = server.address();
      for (const send of [
        (req) => req.end(),
        (req) => { req.write('a'); req.end('b'); },
        (req) => { req.flushHeaders(); req.flushHeaders(); req.end('c'); },
      ])
        await new Promise((resolve) => {
          const req = http.request({ port, agent, method: 'POST' }, (res) => {
            res.setEncoding('utf8').on('data', (text) => console.log(text)).on('end', resolve);
          });
          req.setHeader('x-a', '1');
          send(req);
          console.log('sent', req.headersSent, req.getHeader('cookie'));
        });
      server.close();
    });
  `,
} satisfies ParityCase;
