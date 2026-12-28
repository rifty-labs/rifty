// undici's WebSocket and its bare upgrade: it dials with `net.connect` and writes the handshake itself.
import { createServer } from 'node:http';
import * as undici from 'undici';
import * as undici6 from 'undici6';
import * as undici7 from 'undici7';
import { WebSocketServer } from 'ws';

const server = createServer();
new WebSocketServer({ server }).on('connection', (socket, { url }) =>
  socket.on('message', (data, binary) => socket.send(binary ? data : `${url} ${data}`)),
);
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const { port } = server.address();
const talk = ({ WebSocket }) =>
  new Promise((done) => {
    const got = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/chat`);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      socket.send('hello');
      socket.send(new Uint8Array(200_000));
    };
    socket.onmessage = ({ data }) => {
      if (got.push(data.byteLength ?? data) === 2) socket.close(1000, 'bye');
    };
    socket.onerror = ({ message }) => got.push(`error ${message}`);
    socket.onclose = ({ code, reason, wasClean }) => done([...got, code, reason, wasClean]);
  });
for (const [name, version] of Object.entries({ undici6, undici7, undici8: undici }))
  console.log([name, ...(await talk(version))].join(' '));
const { headers, socket } = await undici.upgrade(`http://127.0.0.1:${port}/`, {
  protocol: 'websocket',
  headers: {
    'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
    'sec-websocket-version': '13',
  },
});
console.log('upgrade', headers.upgrade, headers['sec-websocket-accept']);
socket.destroy();
process.exit();
