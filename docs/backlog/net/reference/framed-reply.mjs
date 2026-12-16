// pnpm exec tsx docs/backlog/net/reference/framed-reply.mjs
import http from 'node:http';
import net from 'node:net';
import rifty from '../../../../packages/net/src/net.ts';
import { dispatchToPort } from '../../../../packages/net/src/registry.ts';

console.log(process.version);
for (const host of [net, rifty]) {
  for (const mode of ['binary', 'reuse', 'write', 'destroy']) {
    const server = host.createServer((socket) => {
      socket.once('data', () =>
        setImmediate(() => {
          const body = Buffer.from(mode === 'binary' ? [255, 0, 128] : [111, 107]);
          socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n`);
          socket.write(body);
          if (mode === 'destroy') socket.destroy();
          if (mode === 'reuse') body.fill(120);
          if (mode === 'binary' || mode === 'reuse') socket.end();
        }),
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/`;
    const result =
      host === rifty
        ? dispatchToPort(port, new Request(url)).then((r) => r.arrayBuffer())
        : new Promise((resolve, reject) => {
            http
              .get(url, { agent: false }, (res) => {
                const chunks = [];
                res.on('data', (b) => chunks.push(b));
                res.on('end', () => resolve(Buffer.concat(chunks)));
              })
              .on('error', reject);
          });
    let timer;
    console.log(
      host === rifty ? 'rifty' : 'node',
      mode,
      await Promise.race([
        result.then(
          (body) => Buffer.from(body).toString('hex'),
          (e) => e.code,
        ),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 500, 'pending');
        }),
      ]),
    );
    clearTimeout(timer);
    server.close();
  }
}
