import type { ParityCase } from '../../src/types.ts';

/**
 * `process.getActiveResourcesInfo()` after requests that waited for a socket of a keep-alive agent or left
 * theirs, around an upgrade, and the timers it names while a request is on its way.
 */
export default {
  kind: 'http',
  code: `
const http = require('node:http');
const { createHash } = require('node:crypto');
const { getActiveResourcesInfo } = require('node:process'); // in-process the free process is the host's
const count = (kind) => getActiveResourcesInfo().filter((name) => name === kind).length;
const sockets = () => count('TCPSocketWrap');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const server = http.createServer((_, res) => res.end('ok'));
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n' +
    'Sec-WebSocket-Accept: ' + createHash('sha1').update(key).digest('base64') + '\\r\\n\\r\\n');
  socket.on('error', () => {}).on('end', () => socket.end());
});
server.listen(0, '127.0.0.1', async () => {
  const to = { host: '127.0.0.1', port: server.address().port };
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  await Promise.all(Array.from({ length: 5 }, () => new Promise((resolve) => {
    http.get({ ...to, agent }, (res) => res.resume().on('end', resolve));
  })));
  agent.destroy();
  await wait(100);
  console.log('queued requests over', sockets());
  await new Promise((resolve) => {
    http.get(to, (res) => res.resume().on('end', resolve)).on('socket', (socket) => socket.emit('agentRemove'));
  });
  await wait(20);
  server.closeAllConnections();
  await wait(100);
  console.log('left the agent', sockets());
  http.get(to).on('error', () => {}).destroy();
  await wait(20);
  server.closeAllConnections();
  await wait(100);
  console.log('destroyed at once', sockets());
  const timer = setTimeout(() => {}, 1e4);
  const timers = [];
  const seen = () => timers.push(count('Timeout'));
  await new Promise((resolve) => {
    http.get(to, (res) => res.resume().on('end', resolve));
    seen();
    process.nextTick(seen);
    setImmediate(seen);
  });
  clearTimeout(timer);
  console.log('timers', timers.join());
  const headers = {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': 13,
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  };
  const socket = await new Promise((resolve) => {
    http.get({ ...to, headers }).on('upgrade', (_, socket) => resolve(socket));
  });
  await wait(50);
  console.log('upgraded', sockets());
  socket.destroy();
  server.close();
  await wait(100);
  console.log('closed', sockets());
});
`,
} satisfies ParityCase;
