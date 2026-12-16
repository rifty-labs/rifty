// pnpm exec tsx docs/backlog/net/reference/ws-unanswered-close.mjs
import { once } from 'node:events';
import nodeHttp from 'node:http';
import { createRequire } from 'node:module';
import riftyHttp from '../../../../packages/net/src/http.ts';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('ws');
console.log(process.version, require('ws/package.json').version);
for (const [name, http] of [
  ['node', nodeHttp],
  ['rifty', riftyHttp],
]) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, closeTimeout: 250 });
  const connection = once(wss, 'connection');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const req = http.request({
    host: '127.0.0.1',
    port: server.address().port,
    agent: false,
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Key': 'AQIDBAUGBwgJCgsMDQ4PEA==',
      'Sec-WebSocket-Version': '13',
    },
  });
  const upgrade = once(req, 'upgrade');
  req.end();
  const [, peer] = await upgrade;
  const [ws] = await connection;
  const closed = once(ws, 'close');
  // Drain the server's Close without writing a reply.
  peer.resume();
  ws.close(1000, 'bye');
  await new Promise((resolve) => setTimeout(resolve, 50));
  console.log(name, '50ms readable', ws._socket.readable, 'close code', (await closed)[0]);
  peer.destroy();
  wss.close();
  server.close();
}
