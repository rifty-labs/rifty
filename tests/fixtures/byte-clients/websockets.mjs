// Who dials with `net.connect` and writes the handshake itself: undici's WebSocket, its bare upgrade, a program.
import { createServer } from 'node:http';
import net from 'node:net';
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

const head = [
  'GET / HTTP/1.1',
  'Host: h',
  'Connection: Upgrade',
  'Upgrade: websocket',
  'Sec-WebSocket-Version: 13',
  'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
  '\r\n',
].join('\r\n');
const opened = [
  'HTTP/1.1 101 Switching Protocols',
  'Connection: Upgrade',
  'Upgrade: websocket',
  'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=',
  '\r\n',
].join('\r\n');
const refused = 'HTTP/1.1 401 No\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nno';
const frame = Buffer.from([0x81, 0x81, 1, 2, 3, 4, 64]);
const message = Buffer.from([0x81, 1, 65]);
/** What the server does with the handshake, what the client writes, whether it reads at once. */
const byHand = (answer, bytes, reads) =>
  new Promise((done) => {
    const seen = [];
    let got = '';
    const own = createServer().on('upgrade', (_req, peer, rest) => {
      answer(
        peer.on('error', () => {}),
        rest,
      );
    });
    own.listen(0, '127.0.0.1', () => {
      const client = net.connect(own.address().port, '127.0.0.1');
      client.on('data', (data) => {
        got += data.toString('latin1');
      });
      for (const event of ['end', 'error', 'close']) client.on(event, () => seen.push(event));
      client.on('close', () => {
        own.close();
        const [answer, rest] = got.split('\r\n\r\n');
        done([...seen, answer.split('\r\n')[0], Buffer.from(rest, 'latin1').toString('hex')]);
      });
      client.write(bytes);
      if (reads) return;
      client.pause();
      setTimeout(() => {
        seen.push('resumed');
        client.resume();
      }, 60);
    });
  });
const burst = (peer) => peer.end(Buffer.concat([Buffer.from(opened), message]));
const hears = (peer, rest) => {
  peer.write(opened);
  if (rest.length > 0) peer.end(message);
  else peer.once('data', () => peer.end(message));
};
const refuses = (peer) => {
  peer.write(refused);
  setTimeout(() => peer.end(), 30);
};
for (const [name, ...row] of [
  ['a burst', burst, head, true],
  ['a burst, paused', burst, head, false],
  ['a frame behind the handshake', hears, Buffer.concat([Buffer.from(head), frame]), true],
  ['a refusal, the end later', refuses, head, true],
  ['a refusal, paused', refuses, head, false],
])
  console.log(`${name}:`, ...(await byHand(...row)));
process.exit();
