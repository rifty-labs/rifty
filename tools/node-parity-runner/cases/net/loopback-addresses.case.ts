/**
 * A server of the project answers at every address of the machine's loopback, `::` that its `address()`
 * says too, whoever asks (ADR-0676); with no server the refusal names the address asked for.
 */
import type { ParityCase } from '../../src/types.ts';
import { websocketServer } from './websocket-server.ts';

const program = String.raw`
const http = require('node:http');
const net = require('node:net');
const { accept, frame } = require('./websocket.cjs');
const told = ({ code, message, address, port }) => [code, message, address, port].join(' ');
const text = (asked) => new Promise((done) => {
  http.get(asked, (res) => { let all = ''; res.on('data', (d) => { all += d; }).on('end', () => done(all)); }).on('error', (error) => done(told(error)));
});
const bare = (host) => host.replace(/[[\]]/g, '');
const callers = {
  'fetch': (host, port) => fetch('http://' + host + ':' + port).then((res) => res.text(), ({ cause }) => told(cause)),
  'http.get(url)': (host, port) => text('http://' + host + ':' + port),
  'http.get(options)': (host, port) => text({ host: bare(host), port }),
  'net.connect': (host, port, family) => new Promise((done) => {
    const socket = net.connect({ host: bare(host), port, family }, () => { socket.write('GET / HTTP/1.1\r\nHost: raw\r\nConnection: close\r\n\r\n'); });
    let all = '';
    socket.on('data', (d) => { all += d; }).on('end', () => done(all.split('\r\n')[0])).on('error', (error) => done(told(error)));
  }),
  'WebSocket': (host, port) => new Promise((done) => {
    const lines = [];
    const ws = new WebSocket('ws://' + host + ':' + port);
    ws.onmessage = ({ data }) => { lines.push(data); ws.close(1000); };
    ws.onerror = () => lines.push('error');
    ws.onclose = ({ code }) => done(lines + ' ' + code);
  }),
};
const hosts = ['127.0.0.1', '127.0.0.2', '0.0.0.0', '[::1]', '[::]', '[0:0:0:0:0:0:0:0]', '[::ffff:0.0.0.0]', '[::ffff:0:0]', '[::ffff:127.0.0.1]', '[::ffff:7f00:2]'];
const server = http.createServer((req, res) => res.end('host ' + req.headers.host.replace(server.address().port, 'PORT')));
server.on('upgrade', (req, socket) => {
  accept(req, socket, (op, body) => socket.end(frame(0x88, body)));
  socket.write(frame(0x81, 'host ' + req.headers.host.replace(server.address().port, 'PORT')));
});
server.listen(0, async () => {
  // Port 2 is nobody's: a program needs a privilege for it. All at once: the runner hears a refusal in 0.5 s.
  const rows = hosts.flatMap((host) => Object.entries(callers).map(async ([name, call]) =>
    [host, name, '|', await call(host, server.address().port), '|', await call(host, 2)]));
  for (const row of await Promise.all(rows)) console.log(...row);
  // A name, however it is written, is looked up to the family asked for.
  for (const family of [4, 6]) {
    const agent = new http.Agent({ keepAlive: true });
    console.log(family, await text({ host: 'LOCALHOST', port: 2, family }), '|', await text({ host: 'localhost', port: 2, family, agent }));
    console.log(await callers['net.connect']('LOCALHOST', 2, family));
    const { connect } = net.Socket.prototype;
    net.Socket.prototype.connect = function (...args) { return connect.apply(this, args); };
    await new Promise((done) => net.connect({ host: 'LocalHost', port: 2, family })
      .on('lookup', (...args) => console.log('lookup', ...args))
      .on('connectionAttempt', (...args) => console.log('attempt', ...args))
      .on('error', () => {}).on('close', done));
    net.Socket.prototype.connect = connect;
  }
  // Both ends of a connection, by the host or by the answer of the program's own lookup, whatever the family.
  const lookup = (at) => (_, { all }, done) => (all ? done(null, [{ address: at, family: net.isIP(at) }]) : done(null, at, net.isIP(at)));
  const ends = (options) => new Promise((done) => {
    const socket = net.connect(options, () => { done([socket.remoteAddress, socket.remoteFamily, socket.localAddress].join(' ')); socket.destroy(); }).on('error', (error) => done(told(error)));
  });
  const got = (options) => new Promise((done) => {
    const req = http.get(options, (res) => { done(req.socket.remoteAddress); res.resume(); }).on('error', (error) => done(told(error)));
  });
  for (const at of ['127.0.0.2', '0.0.0.0', '::', '0:0:0:0:0:0:0:1', '::ffff:0.0.0.0', '::ffff:0:0', '::ffff:7f00:2']) {
    console.log('ends', at, '|', await ends({ host: at, port: server.address().port }));
    for (const port of [server.address().port, 2]) console.log('lookup', at, '|', await ends({ host: 'localhost', port, lookup: lookup(at) }));
  }
  const { connect } = net.Socket.prototype;
  for (const [family, at] of [[6, '::1'], [4, '127.0.0.1'], [0, '::1'], [4, '127.0.0.2'], [6, '::'], [4, '0.0.0.0']])
    for (const port of [server.address().port, 2]) {
      const options = { host: 'localhost', port, family, lookup: lookup(at) };
      console.log('lookup', family, at, '|', await ends(options), '|', await got({ ...options, createConnection: () => net.connect(options) }));
      net.Socket.prototype.connect = function (...args) { return connect.apply(this, args); };
      console.log('own connect', family, at, '|', await got({ ...options, agent: false }));
      net.Socket.prototype.connect = connect;
    }
  // A second answer comes too late, and is the one the error names.
  await new Promise((done) => net.connect({ host: 'localhost', port: server.address().port, family: 4, lookup: (_, options, answer) => { answer(null, '127.0.0.1', 4); answer(null, '127.0.0.2', 4); } })
    .on('error', ({ code, address }) => console.log(code, address)).on('close', done));
  // The request's own field is the program's: nothing of its way is read off it.
  for (const port of [server.address().port, 2])
    await new Promise((done) => {
      const req = http.get({ host: '127.0.0.1', port, agent: false }, (res) => res.resume().on('end', () => done(console.log(res.statusCode))));
      Object.defineProperty(req, 'host', { get() { throw new Error('read'); } });
      req.on('error', (error) => done(console.log(told(error))));
    });
  server.close();
  server.closeAllConnections();
});
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'websocket.cjs': websocketServer, 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
