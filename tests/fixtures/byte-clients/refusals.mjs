import { createServer } from 'node:http';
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
await failed('no host', net.connect(port).end('GET / HTTP/1.1\r\n\r\n'));
const asks = request.replace('\r\n\r\n', '\r\nExpect: 100-continue\r\n\r\n');
await failed('expect', net.connect(port).end(asks));
await failed('dot path', net.connect(port).end(request.replace('/', '/a/../b')));
await failed('half', net.connect(port).end(request.slice(0, -2)));

// What a refused WebSocket handshake leaves behind: for its server's socket, never for its 'request'.
let asked = 0;
const refuses = createServer(() => asked++).on('upgrade', (_req, peer) => {
  peer.on('error', () => {});
  setTimeout(() => peer.write('HTTP/1.1 401 No\r\nContent-Length: 0\r\n\r\n'), 20);
});
await new Promise((resolve) => refuses.listen(0, resolve));
const upgrade = 'GET / HTTP/1.1\r\nHost: h\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n';
const handshake = `${upgrade}Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AQIDBAUGBwgJCgsMDQ4PEA==\r\n\r\n`;
const again = net.connect(refuses.address().port);
again.once('data', () => again.write(request)).write(handshake);
await failed('after a refusal', again);
const early = net.connect(refuses.address().port);
early.write(handshake);
early.write(Buffer.from([0x81, 0x81, 1, 2, 3, 4, 64]));
await failed('before a refusal', early.resume());
// Its program leaves while it waits: Node wrote it at once.
const waits = net.connect(refuses.address().port);
waits.write(handshake);
const told = new Promise((resolve) => waits.write('frame', resolve));
refuses.once('upgrade', () => waits.destroy());
console.log('left', (await told).code);
console.log(`asked ${asked}`); // A terminal colours a bare number.
refuses.close();

const host = 'db.example';
const to = (options) => () => tls.connect({ host, port: 443, servername: host, ...options });
thrown('ca', to({ ca: 'PEM' }));
thrown('cert', to({ cert: 'PEM', key: 'PEM' }));
thrown('rejectUnauthorized', to({ rejectUnauthorized: false }));
thrown('checkServerIdentity', to({ checkServerIdentity: () => {} }));
thrown('servername', to({ servername: 'other.example' }));
thrown('h2', to({ ALPNProtocols: ['h2'] }));
thrown('localAddress', () => net.connect({ host, port: 80, localAddress: '10.0.0.1' }));
thrown('own tls', () => tls.connect({ port }));
server.close();
