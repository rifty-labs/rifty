import { Agent, createServer, get } from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import Redis from 'ioredis';
import pg from 'pg';

const say = (name, error) => console.log(name, error.name, error.message);
const failed = (name, emitter) =>
  new Promise((resolve) =>
    emitter.on('error', (error) => {
      say(name, error);
      resolve();
    }),
  );
const thrown = (name, run) => {
  try {
    run().destroy();
    console.log(name, 'no error');
  } catch (error) {
    say(name, error);
  }
};
const server = createServer((_req, res) => res.end());
await new Promise((resolve) => server.listen(0, resolve));
const { port } = server.address();

const redis = new Redis(port, { retryStrategy: null, enableReadyCheck: false });
await failed('ioredis', redis);
await new pg.Client({ host: 'localhost', port }).connect().catch((error) => say('pg', error));
await failed(
  'smtp',
  net
    .connect(port)
    .on('error', () => {})
    .end('EHLO me\r\n'),
);

const request = 'GET / HTTP/1.1\r\nHost: own.test\r\n\r\n';
await failed('two at once', net.connect(port).end(request + request));
await failed('half', net.connect(port).end(request.slice(0, -2)));

// Behind a WebSocket handshake nothing goes out before the 101, nor after a refusal.
let asked = 0;
const refuses = createServer(() => asked++).on('upgrade', (_req, peer) => {
  peer.on('error', () => {});
  setTimeout(() => peer.write('HTTP/1.1 401 No\r\nContent-Length: 0\r\n\r\n'), 20);
});
const plain = createServer((_req, res) => res.end(`${asked++}`));
for (const it of [refuses, plain]) await new Promise((resolve) => it.listen(0, resolve));
const upgrade = 'GET / HTTP/1.1\r\nHost: h\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n';
const handshake = `${upgrade}Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AQIDBAUGBwgJCgsMDQ4PEA==\r\n\r\n`;
const behind = async (name, server, write) => {
  const seen = [];
  const socket = net.connect({ port: server.address().port, highWaterMark: 16 });
  const told = (error) => seen.push(`told ${error?.message.split(' (')[0]}`);
  for (const event of ['error', 'close']) socket.on(event, () => seen.push(event));
  await new Promise((resolve) => {
    socket.on('close', () => setImmediate(resolve));
    write(socket, told);
  });
  console.log(name, seen.join(', '));
};
await behind('in one write', refuses, (socket, told) => socket.write(`${handshake}frame`, told));
await behind('in the next', refuses, (socket, told) => {
  socket.write(handshake);
  socket.write('frame', told);
});
await behind('with the end', refuses, (socket, told) => {
  socket.write(handshake);
  socket.end('frame', told);
});
await behind('a request', plain, (socket, told) => socket.write(handshake + request, told));
await behind('after a refusal', refuses, (socket, told) => {
  socket.write(handshake);
  socket.once('data', () => socket.write(request, told));
});
console.log(`asked ${asked}`); // A terminal colours a bare number.
refuses.close();
plain.close();

// The page asks a host outside, no server of the project.
const host = 'db.example';
const outside = (bytes) => net.connect(80, host).end(bytes);
await failed('no host', outside('GET / HTTP/1.1\r\n\r\n'));
const asks = request.replace('\r\n\r\n', '\r\nExpect: 100-continue\r\n\r\n');
await failed('expect', outside(asks));
await failed('dot path', outside(request.replace('/', '/a/../b')));

const to = (options) => () => tls.connect({ host, port: 443, servername: host, ...options });
thrown('ca', to({ ca: 'PEM' }));
thrown('cert', to({ cert: 'PEM', key: 'PEM' }));
thrown('rejectUnauthorized', to({ rejectUnauthorized: false }));
thrown('checkServerIdentity', to({ checkServerIdentity: () => {} }));
thrown('servername', to({ servername: 'other.example' }));
thrown('h2', to({ ALPNProtocols: ['h2'] }));
thrown('localAddress', () => net.connect({ host, port: 80, localAddress: '10.0.0.1' }));
thrown('family', () => net.connect({ host, port: 80, family: 4 }));
await failed('request family', get({ host, family: 6 }));
await failed("its agent's", get({ host, agent: new Agent({ family: 4 }) }));
thrown('own tls', () => tls.connect({ port }));
server.close();
