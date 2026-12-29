import type { ParityCase } from '../../src/types.ts';

// console.log(err) shows them in the order they were set: `listen` alone has `code` first.
const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const net = require('node:net');
    const { once } = require('node:events');
    const failed = (emitter) => new Promise((resolve) => emitter.on('error', resolve));
    const show = (name, err) => console.log(name, Object.keys(err).join(), err.errno, err.code, err.syscall);
    (async () => {
      const host = '127.0.0.1';
      const server = http.createServer((req, res) => res.writeHead(200, { connection: 'close' }).end());
      server.listen(0, host);
      await once(server, 'listening');
      const { port } = server.address();
      show('in use', await failed(net.createServer().listen(port, host)));

      const ended = net.connect({ port, host, allowHalfOpen: true });
      ended.resume().write('GET / HTTP/1.1\\r\\nHost: own.test\\r\\n\\r\\n');
      await once(ended, 'end');
      const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
      await wait();
      const reset = failed(ended);
      ended.write('a');
      await wait();
      ended.write('b');
      show('write after the end', await reset);

      server.close();
      // A port let go may be another program's by now; this one no program can take.
      show('net refused', await failed(net.connect({ port: 1, host })));
      show('http refused', await failed(http.get({ port: 1, host })));
    })();
  `,
};
export default c;
