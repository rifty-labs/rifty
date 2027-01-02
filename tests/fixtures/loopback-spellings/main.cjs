// Every spelling of a loopback host by every way a program goes to a host (C07). Argument: the port, which the
// test's witness also has on the machine's own loopback; the TLS server has the next one.
const dns = require('node:dns');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const { accept, frame } = require('./websocket.cjs');

const port = Number(process.argv[2]);
const tlsPort = port + 1;
const fullwidth = (text) =>
  text.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
// [the host as options take it, as a URL names it]
const hosts = [
  ...[
    '127.1',
    '127.0.1',
    '0x7f.1',
    '0x7f.0.0.1',
    '0177.0.0.1',
    '2130706433',
    '0x7f000001',
    '017700000001',
  ],
  ...[
    '0X7F.0.0.01',
    '127.0.0.01',
    '127.65535',
    '127.3.4.5',
    '127.255.255.254',
    '0',
    '0.0.0.0',
    '127.0.0.1',
  ],
  ...[
    'LOCALHOST',
    'LocalHost',
    'localhost.',
    'LOCALHOST.',
    fullwidth('localhost'),
    fullwidth('LOCALHOST'),
  ],
  ...[
    fullwidth('127.0.0.1'),
    'localhost\u3002',
    '127.0.0.1.',
    '127.1.',
    '0.0.0.0.',
    '%6Cocalhost',
    '127%2E0.0.1',
  ],
  // A URL drops the tab and takes the user for its own part.
  ...['127.0.0.1\t', 'local\thost', 'own@127.1'],
  ...[
    '::1',
    '::',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:0:0:1',
    '::ffff:0.0.0.0',
    'foo.localhost',
  ],
].map((host) => [host, host.includes(':') ? `[${host}]` : host]);

const cap = (promise) => {
  let timer;
  const late = new Promise((done) => {
    timer = setTimeout(done, 8000, 'TIMEOUT');
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};
const told = (e) => (e && (e.cause?.code ?? e.code ?? e.name)) || String(e);
const line = (all) => String(all).split('\r\n')[0];
const bytes = (socket, id) =>
  new Promise((done) => {
    let all = '';
    socket
      .on('error', (e) => done(told(e)))
      .on('data', (d) => {
        all += d;
      })
      .on('close', () => done(line(all) || 'closed'));
    socket.write(`GET /${id} HTTP/1.1\r\nHost: raw\r\nConnection: close\r\n\r\n`);
  });
const raw = (id, ...args) =>
  new Promise((done) => {
    const socket = net.connect(...args).on('error', (e) => done(told(e)));
    socket.on('connect', () => bytes(socket, id).then(done));
  });
const get = (lib, id, ...args) =>
  new Promise((done) => {
    const req = lib.get(...args, (res) => {
      let all = '';
      res
        .on('data', (d) => {
          all += d;
        })
        .on('end', () => done(`${res.statusCode} ${all}`));
    });
    req
      .on('error', (e) => done(told(e)))
      .on('upgrade', (res, socket) => {
        done(`upgrade ${res.statusCode}`);
        socket.destroy();
      });
  });
const upgrade = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'Sec-WebSocket-Version': '13',
};
const paths = {
  'net.connect(port, host)': (id, host) => raw(id, port, host),
  'net.connect({ host })': (id, host) => raw(id, { host, port }),
  'tls.connect({ host })': (id, host) =>
    new Promise((done) => {
      const socket = tls
        .connect({ host, port: tlsPort, rejectUnauthorized: false })
        .on('error', (e) => done(told(e)));
      socket.on('secureConnect', () => bytes(socket, id).then(done));
    }),
  'http.get({ host })': (id, host) => get(http, id, { host, port, path: `/${id}`, agent: false }),
  'http.get(url)': (id, host, url) => get(http, id, `http://${url}:${port}/${id}`),
  'http.get(upgrade)': (id, host) =>
    get(http, id, { host, port, path: `/${id}`, headers: upgrade }),
  'https.get({ host })': (id, host) =>
    get(https, id, { host, port: tlsPort, path: `/${id}`, rejectUnauthorized: false }),
  // The certificate is checked: an option that leaves that out is one the page's fetch has not, and refuses by itself.
  'https.get({ host }), checked': (id, host) =>
    get(https, id, { host, port: tlsPort, path: `/${id}` }),
  'https.get(url)': (id, host, url) =>
    get(https, id, `https://${url}:${tlsPort}/${id}`, { rejectUnauthorized: false }),
  fetch: (id, host, url) =>
    fetch(`http://${url}:${port}/${id}`).then(
      async (res) => `${res.status} ${await res.text()}`,
      told,
    ),
  WebSocket: (id, host, url) =>
    new Promise((done) => {
      const ws = new WebSocket(`ws://${url}:${port}/${id}`);
      ws.onmessage = ({ data }) => {
        done(`message ${data}`);
        ws.close();
      };
      ws.onerror = () => done('error');
    }),
  'dns.lookup, then net.connect': (id, host) =>
    new Promise((done) =>
      dns.lookup(host, { family: 4 }, (e, address) =>
        e ? done(told(e)) : raw(id, port, address).then(done),
      ),
    ),
};

const server = http.createServer((req, res) => res.end('ok'));
server.on('upgrade', (req, socket) => {
  accept(req, socket, (op, body) => socket.end(frame(0x88, body)));
  socket.write(frame(0x81, 'ok'));
});
const secure = tls.createServer(
  { key: fs.readFileSync('agent1-key.pem'), cert: fs.readFileSync('agent1-cert.pem') },
  (socket) => {
    socket.once('data', () =>
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\ntls'),
    );
  },
);
server.listen(port, () =>
  secure.listen(tlsPort, async () => {
    // Host by host: all at once, a slow machine's TLS handshakes wait for each other past the cap.
    for (const [host, url] of hosts) {
      const rows = Object.entries(paths).map(async ([name, run], p) =>
        [
          host.includes('%') || /[^ -~]/.test(host) ? JSON.stringify(host) : host,
          name,
          await cap(
            new Promise((done) => done(run(`${encodeURIComponent(host)}-${p}`, host, url))).catch(
              (e) => `throw ${told(e)}`,
            ),
          ),
        ].join('\t'),
      );
      for (const row of await Promise.all(rows)) console.log(row);
    }
    server.close();
    secure.close();
  }),
);
