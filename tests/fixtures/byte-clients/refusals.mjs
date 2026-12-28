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
// SMTP, FTP, MySQL: the server speaks first.
const mail = net.createServer((socket) => socket.end('220 ready\r\n'));
await new Promise((resolve) => mail.listen(0, resolve));
const early = new net.Socket().resume();
await Promise.all([
  failed('silent', net.connect(mail.address().port).resume()),
  failed('silent', early.connect(mail.address().port)),
]);
mail.close();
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
