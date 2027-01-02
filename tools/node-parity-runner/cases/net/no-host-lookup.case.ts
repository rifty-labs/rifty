/**
 * A host that is no address and no name to Node while a URL makes it loopback (`127.0.0.1.`, `%6Cocalhost`; C07):
 * its failed `'lookup'` comes after `net.connect` returned, in the caller's async context, and holds the process; the
 * program's own `lookup` is asked instead of it, and takes the socket to the project. So is it of a number only
 * `getaddrinfo` reads (`127.1`): that is a name to `net.connect`. `https.request` by a host with a tab, a path or a
 * user in it goes nowhere either, whatever its URL says.
 */
import type { ParityCase } from '../../src/types.ts';

const program = String.raw`
const { AsyncLocalStorage } = require('node:async_hooks');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const context = new AsyncLocalStorage();
const hosts = ['127.0.0.1.', '%6Cocalhost', '127.1'];
const heard = (socket, log) => new Promise((done) => {
  socket.on('lookup', (error, address, family, host) => log.push(['lookup', error && error.code, address, family, host, context.getStore()].join(' ')))
    .on('connect', () => { log.push('connect'); socket.end('GET / HTTP/1.1\r\nHost: raw\r\nConnection: close\r\n\r\n'); })
    .on('data', (data) => log.push(String(data).split('\r\n')[0]))
    .on('error', (error) => log.push(['error', error.code, error.errno, error.syscall, error.hostname, error.message, context.getStore()].join(' ')))
    .on('close', () => done(log));
});
(async () => {
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  for (const host of hosts) {
    const log = [];
    // Of a name it finds, rifty tells no 'lookup' (backlog net/path-socket-differences).
    if (host !== '127.1') {
    // The listeners come after the call, as a program's do.
    const socket = context.run('mine', () => net.connect(port, host));
    log.push('returned');
    process.nextTick(() => log.push('tick'));
    console.log(host, await heard(socket, log));
    }
    const answers = (error, address) => (name, options, done) => {
      if (error) return setImmediate(done, error);
      setImmediate(done, null, options.all ? [{ address, family: 4 }] : address, 4);
    };
    console.log(host, 'own lookup', (await heard(net.connect({ port, host, lookup: answers(null, '127.0.0.1') }), [])).slice(0, 3));
    console.log(host, 'own error', await heard(net.connect({ port, host, lookup: answers(Object.assign(new Error('mine'), { code: 'MINE' })) }), []));
  }
  for (const host of ['127.1', '2130706433'])
    console.log(host, 'family 6', (await heard(net.connect({ port, host, family: 6 }), [])));
  const asked = http.get({ host: hosts[0], port, createConnection: () => net.connect(port, hosts[0]) });
  console.log('over a socket', await new Promise((done) => asked.on('response', (res) => done(res.statusCode)).on('error', (error) => done(error.code))));
  // What a URL cuts off or takes for its own parts: the page would fetch a loopback URL. No certificate option, which
  // refuses on its own. rifty asks no server for such a name: its NotImplementedError (compat node:dns).
  for (const host of ['127.0.0.1\t', 'local\thost', '127\n.1', '127.0.0.1:' + port + '/', 'localhost:' + port + '?', 'own@127.1', '127.0.0.1.'])
    for (const headers of [{}, { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' }]) {
      const said = await new Promise((done) => https.get({ host, port, headers, setHost: false }, () => done('answered')).on('error', done));
      console.log(JSON.stringify(host).replace(port, 'PORT'), Object.keys(headers).length > 0, said.code === 'ENOTFOUND' || said.name === 'NotImplementedError' ? 'no such host' : said);
    }
  server.close();
  // Nothing else holds the process.
  server.on('close', () => net.connect(port, hosts[0]).on('error', (error) => console.log('last', error.code)));
})();
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
