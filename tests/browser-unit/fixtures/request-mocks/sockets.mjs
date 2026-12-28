/** msw 3 and nock 15 take the program's sockets: its own connections, `ws`, raw bytes; then let them be. */
import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import net from 'node:net';
import { HttpResponse, http as on } from 'msw';
import { setupServer } from 'msw/node';
import WebSocket, { WebSocketServer } from 'ws';
import { byFetch, run, through } from './ask.mjs';

const { connect } = net.Socket.prototype;
const context = new AsyncLocalStorage();
let asked = 0;
const server = http.createServer((req, res) => {
  asked++;
  res.setHeader('connection', 'close');
  if (req.url === '/away') res.writeHead(302, { location: 'http://api.example.com/user' });
  res.end(`real ${req.method} ${req.url}`);
});
new WebSocketServer({ server }).on('connection', (socket, { url }) => {
  asked++;
  if (url === '/burst') {
    socket.send('at once');
    return socket.close(1000, 'done');
  }
  socket.on('message', (data, binary) => socket.send(binary ? data : `echo ${data}`));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const { port } = server.address();
const own = `http://127.0.0.1:${port}`;

class Wired extends http.Agent {
  createConnection(options) {
    return net.connect(options.port, options.host);
  }
}
const overWebSocket = (options) =>
  new Promise((done, fail) => {
    const got = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/`, options);
    socket.on('error', fail).on('close', (code, reason) => done([...got, code, String(reason)]));
    socket.on('open', () => {
      socket.send('hello');
      socket.send(Buffer.alloc(100_000, 7));
    });
    socket.on('message', (data, binary) => {
      if (got.push(binary ? data.length : String(data)) === 2) socket.close(1000, 'bye');
    });
  });
/** Its server speaks and closes at once, while the program does not read. */
const paused = (options) =>
  new Promise((done, fail) => {
    const got = [];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/burst`, options);
    socket.on('error', fail).on('close', (code, reason) => done([...got, code, String(reason)]));
    socket.on('message', (data) => got.push(String(data)));
    socket.on('open', () => {
      socket.pause();
      setTimeout(() => {
        got.push('resumed');
        socket.resume();
      }, 50);
    });
  });
const raw = () =>
  new Promise((done) => {
    let got = '';
    const socket = net.connect(port, '127.0.0.1');
    socket.on('connect', () =>
      socket.write(`GET /raw HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`),
    );
    socket.on('data', (data) => {
      got += data;
    });
    socket.on('error', ({ message }) => {
      got = message;
    });
    socket.on('close', (failed) =>
      done([got.split('\r\n').at(0), got.split('\r\n').at(-1), failed]),
    );
  });
const lookup = (_host, options, done) =>
  setTimeout(
    () =>
      options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4),
    5,
  );
const looked = () =>
  new Promise((done, fail) => {
    const options = { host: 'localhost', port, path: '/looked', lookup, agent: false };
    http
      .get(options, (res) => res.resume().on('end', () => done(res.statusCode)))
      .on('error', fail);
  });
const counted = async (ask) => {
  const before = asked;
  const answer = await ask().catch(({ code, message, cause }) => [
    code,
    cause?.code,
    message.replace(`localhost:${port}`, 'own'),
  ]);
  return [answer, asked - before];
};
const rows = (title, more = {}) =>
  Object.fromEntries(
    Object.entries({
      http: () => through(`${own}/free`),
      'an agent of its own': () => through(`${own}/free`, { agent: new Wired() }),
      fetch: () => byFetch(`${own}/free`),
      ws: () => overWebSocket(),
      'ws over net.connect': () => overWebSocket(wired),
      'ws, paused': () => paused(),
      'ws over net.connect, paused': () => paused(wired),
      raw,
      ...more,
    }).map(([name, ask]) => [`${title}: ${name}`, () => counted(ask)]),
  );
const wired = { createConnection: ({ host, port }) => net.connect({ host, port }) };
const taken = { 'an own lookup': looked };

const mocks = setupServer(
  on.get('http://api.example.com/user', () => HttpResponse.text(`mocked ${context.getStore()}`)),
);
let nock;
await run({
  ...rows('no mock'),
  'msw takes the sockets': () => {
    mocks.listen({ onUnhandledRequest: 'bypass', onUnhandledFrame: 'bypass' });
    return net.Socket.prototype.connect === connect;
  },
  ...rows('msw', taken),
  'msw: mocked, an agent of its own': () =>
    through('http://api.example.com/user', { agent: new Wired() }),
  'msw: mocked, the context of http': () =>
    context.run('mine', () => through('http://api.example.com/user')),
  'msw: mocked, the context of fetch': () =>
    context.run('mine', () => byFetch('http://api.example.com/user')),
  'msw: a redirect to a mocked host': () => byFetch(`${own}/away`),
  'msw is closed': () => {
    mocks.close();
    return net.Socket.prototype.connect === connect;
  },
  ...rows('msw closed'),
  'nock lets nothing out': async () => {
    ({ default: nock } = await import('nock'));
    nock.disableNetConnect();
  },
  ...rows('nock', taken),
  'nock lets one host out': () => {
    nock.enableNetConnect(/127\.0\.0\.1/);
    return through(`${own}/free`);
  },
  'nock is gone': () => {
    nock.enableNetConnect();
    nock.restore();
    return net.Socket.prototype.connect === connect;
  },
  ...rows('nock gone'),
  'a tracer': () => {
    net.Socket.prototype.connect = function (...args) {
      return connect.apply(this, args);
    };
  },
  ...rows('traced'),
});
