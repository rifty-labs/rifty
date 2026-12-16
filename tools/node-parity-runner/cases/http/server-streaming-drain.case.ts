import type { ParityCase } from '../../src/types.ts';

// Cross the byte HWM on the first write. A Promise is truthy and must fail this Node write loop.
const c: ParityCase = {
  kind: 'http',
  expected: 'pressure:true\nstatus:200\nlen:70536\nfirst:chunk-0000\nlast:chunk-0499',
  code: `
    const http = require('node:http');

    const N = 500;
    const server = http.createServer();
    server.on('request', (req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      let i = 0;
      const pump = () => {
        while (i < N) {
          // Each chunk is exactly 10 bytes: "chunk-NNNN".
          const chunk = 'chunk-' + String(i).padStart(4, '0');
          i++;
          if (!res.write(chunk)) {
            res.once('drain', pump);
            return;
          }
        }
        res.end();
      };
      const result = res.write('x'.repeat(65536));
      console.log('pressure:' + (result === false && res.writableNeedDrain));
      if (result) pump();
      else res.once('drain', pump);
    });

    server.listen({ port: 0, host: '127.0.0.1' }, async () => {
      const port = server.address().port;
      const r = await __riftyHttpRequest(port, '/stream');
      console.log('status:' + r.status);
      console.log('len:' + r.body.length);
      console.log('first:' + r.body.slice(65536, 65546));
      console.log('last:' + r.body.slice(-10));
    });
  `,
};

export default c;
