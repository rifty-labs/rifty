import type { ParityCase } from '../../src/types.ts';

// Once a write is told done its buffer is the program's again.
const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const server = http.createServer(async (req, res) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const parts = [];
      for await (const part of req) parts.push(part);
      res.end(Buffer.concat(parts));
    });
    server.listen(0, () => {
      const req = http.request({ port: server.address().port, method: 'POST', agent: false }, (res) =>
        res.on('data', (data) => console.log(String(data))).on('end', () => server.close()),
      );
      const buffer = Buffer.from('hello');
      req.write(buffer, () => {
        buffer.fill(97);
        req.write(buffer, () => {
          buffer.fill(98);
          req.end('!');
        });
      });
    });
  `,
};
export default c;
