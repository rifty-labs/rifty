import type { ParityCase } from '../../src/types.ts';

/** `Expect` in the options: the head goes out at once, the body when the program has it. */
export default {
  kind: 'http',
  code: `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      console.log('head', req.method, req.url, req.headers.expect);
      let body = '';
      req.on('data', (part) => { body += part; }).on('end', () => res.end(body));
    });
    server.listen(0, async () => {
      const { port } = server.address();
      const expect = '100-continue';
      for (const [path, headers] of Object.entries({
        '/object': { Expect: expect, 'Content-Length': 4 },
        '/delete': { Expect: expect, 'Content-Length': 4 },
        '/delete/chunked': { Expect: expect, 'Transfer-Encoding': 'chunked' },
        '/delete/bare': { Expect: expect },
        '/array': ['Host', 'localhost', 'Expect', expect, 'Content-Length', '4', 'Connection', 'close'],
      }))
        await new Promise((resolve) => {
          const method = path.startsWith('/delete') ? 'DELETE' : 'POST';
          const req = http.request({ port, path, method, headers }, (res) => {
            res.setEncoding('utf8').on('data', (text) => console.log(text)).on('end', resolve);
          });
          console.log(path, req.headersSent);
          try {
            req.setHeader('x-late', '1');
          } catch (error) {
            console.log(error.code);
          }
          setTimeout(() => { console.log('body'); req.end(path === '/delete/bare' ? undefined : 'body'); }, 60);
        });
      server.close();
    });
  `,
} satisfies ParityCase;
