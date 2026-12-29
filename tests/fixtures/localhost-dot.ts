import { websocketServer } from '../../tools/node-parity-runner/cases/net/websocket-server.ts';

const main = String.raw`
const http = require('node:http');
const net = require('node:net');
const { accept, frame } = require('./websocket.cjs');
const server = http.createServer((req, res) => {
  // A page: its WebSocket is the bridge's.
  res.setHeader('content-type', 'text/html');
  res.end(req.headers.host);
});
server.on('upgrade', (req, socket) => {
  accept(req, socket, (op, body) => socket.end(frame(0x88, body)));
  socket.write(frame(0x81, req.headers.host));
});
const get = (asked) => new Promise((done, fail) => {
  http.get(asked, (res) => { let all = ''; res.on('data', (d) => { all += d; }).on('end', () => done(all)); }).on('error', fail);
});
const raw = (host, port) => new Promise((done, fail) => {
  let all = '';
  net.connect({ host, port }, function () { this.write('GET / HTTP/1.1\r\nHost: raw\r\nConnection: close\r\n\r\n'); })
    .on('data', (d) => { all += d; }).on('end', () => done(all.split('\r\n')[0])).on('error', fail);
});
const socket = (url) => new Promise((done) => {
  const ws = new WebSocket(url);
  ws.onmessage = ({ data }) => { ws.close(1000); done(data); };
  ws.onclose = ({ code }) => done(code);
});
server.listen(3419, async () => {
  const told = async (name, run) => console.log(name, await run.catch(({ name, code }) => code ?? name));
  const host = 'localhost.';
  await told('fetch', fetch('http://localhost.:3419').then((res) => res.text()));
  await told('http url', get('http://localhost.:3419'));
  await told('http options', get({ host, port: 3419 }));
  await told('net', raw(host, 3419));
  await told('WebSocket', socket('ws://localhost.:3419'));
  // A program with its own connect() takes the one of Node, compiled into http-parser.wasm.
  const { connect } = net.Socket.prototype;
  net.Socket.prototype.connect = function (...args) {
    this.once('lookup', (error, address) => console.log('looked up', address));
    return connect.apply(this, args);
  };
  await told('own connect', get({ host, port: 3419, family: 4, agent: false }));
  net.Socket.prototype.connect = connect;
  await told('nobody', get({ host, port: 2 }));
  // Names that only look like it: the browser asks for them, and finds none.
  await told('outside', fetch('http://localhost.rifty.invalid:3419').then((res) => res.text()));
  await told('outside', fetch('http://notlocalhost:3419').then((res) => res.text()));
  if (process.argv[2] !== 'stay') { server.close(); server.closeAllConnections(); }
});
`;

/**
 * `localhost.`, with its dot, is the project. Not a parity row: Node asks the system's resolver, which knows
 * the name on a machine with systemd-resolved, and not by `/etc/hosts` alone.
 * Run with `--no-warnings`: rifty tells of each site outside that gave no answer.
 */
export const localhostDot = {
  files: { 'main.cjs': main, 'websocket.cjs': websocketServer },
  out: [
    'fetch localhost.:3419',
    'http url localhost.:3419',
    'http options localhost.:3419',
    'net HTTP/1.1 200 OK',
    'WebSocket localhost.:3419',
    'looked up 127.0.0.1',
    'own connect localhost.:3419',
    'nobody ECONNREFUSED',
    'outside TypeError',
    'outside TypeError',
    '',
  ].join('\n'),
};
