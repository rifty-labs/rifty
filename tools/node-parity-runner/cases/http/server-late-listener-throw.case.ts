import type { ParityCase } from '../../src/types.ts';

/** What a listener throws on a request few servers meet is an uncaught exception, no rejection. */
export default {
  kind: 'http',
  code: `
    const http = require('node:http');
    let next;
    process.on('uncaughtException', (error, origin) => {
      console.log(origin, error.message);
      next();
    });
    process.on('unhandledRejection', (error) => console.log('rejection', error.message));
    const server = http.createServer((req) => req.resume().on('error', () => {}));
    server.on('clientError', (error, socket) => {
      socket.destroy();
      throw new Error('by clientError ' + error.code);
    });
    server.on('upgrade', (req, socket) => {
      socket.destroy();
      throw new Error('by upgrade ' + req.url);
    });
    const upgrade = {
      Connection: 'Upgrade', Upgrade: 'websocket',
      'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    };
    server.listen(0, async () => {
      const { port } = server.address();
      for (const [options, body] of [
        [{ method: 'POST', headers: { 'Content-Length': 2 } }, 'body'],
        [{ method: 'FOO' }],
        [{ path: 'http://h/x', headers: upgrade }],
        [{ path: 'a/b', headers: upgrade }],
      ])
        await new Promise((resolve) => {
          next = resolve;
          http.request({ port, agent: false, ...options }).on('error', () => {}).end(body);
        });
      server.close(() => console.log('closed'));
    });
  `,
} satisfies ParityCase;
