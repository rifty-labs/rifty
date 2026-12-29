import type { ParityCase } from '../../src/types.ts';

// `102` and `103` ahead of an answer: `fetch` tells of neither, the server goes on, and the answer is whole.
export default {
  kind: 'http',
  nodeFetch: true,
  code: `
    const http = require('node:http');
    (async () => {
      const server = http.createServer((req, res) => {
        const told = [];
        res.writeProcessing();
        res.writeEarlyHints({ link: '</a.css>; rel=preload' }, () => told.push('hints'));
        told.push(res.headersSent, res.statusCode);
        req.resume().on('end', () => {
          if (req.url === '/raw') req.socket.write('HTTP/1.1 103 Early Hints\\r\\nx-raw: 1\\r\\n\\r\\n');
          res.setHeader('x-own', '1').end(JSON.stringify([req.method, told]));
        });
      });
      await new Promise((ok) => server.listen(0, ok));
      const base = 'http://localhost:' + server.address().port;
      for (const [path, options] of [['/'], ['/raw'], ['/', { method: 'POST', body: 'body' }], ['/', { method: 'HEAD' }]]) {
        const { status, headers, body } = await fetch(base + path, options);
        console.log(path, status, headers.get('link'), headers.get('x-raw'), headers.get('x-own'), body && (await new Response(body).text()));
      }
      server.closeAllConnections();
      server.close();
    })();
  `,
} satisfies ParityCase;
