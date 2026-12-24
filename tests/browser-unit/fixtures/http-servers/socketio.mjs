import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { get } from './get.mjs';

const http = createServer((_req, res) => res.end('page'));
const server = new Server(http);
server.on('connection', (socket) => socket.on('chat', (text, ack) => ack(`got ${text}`)));
http.listen(4393);
for (const transport of ['polling', 'websocket']) {
  const client = io('http://localhost:4393', { transports: [transport] });
  client.on('connect_error', (err) => console.log('connect_error', err.message));
  await new Promise((resolve) => client.on('connect', resolve));
  console.log(client.io.engine.transport.name, await client.emitWithAck('chat', 'hi'));
  client.close();
}
console.log(await get(4393, '/'));
await server.close();
console.log(`closed ${!http.listening}`);
const closed = performance.now();
process.on('exit', () => console.log(`exits at once ${performance.now() - closed < 5000}`));
