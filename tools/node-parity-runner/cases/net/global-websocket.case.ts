/** A program's global `WebSocket` to a server of its own: the class, its events, refusals and ends as undici's. */
import type { ParityCase } from '../../src/types.ts';
import { websocketServer } from './websocket-server.ts';

const program = String.raw`
const http = require('node:http');
const { accept, frame } = require('./websocket.cjs');
const log = (...values) => console.log(...values);
const seen = [];
const server = http.createServer().on('upgrade', (req, socket) => {
  const path = req.url;
  if (path === '/refuse') return void socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 2\r\n\r\nno');
  if (path === '/drop') return void socket.destroy();
  if (path === '/key') {
    socket.on('error', () => {});
    return void socket.write('HTTP/1.1 101 X\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: zzz\r\n\r\n');
  }
  if (path === '/headers') seen.push([req.headers['x-a'], req.headers.cookie, req.headers.origin].join(' '));
  accept(req, socket, (op, body) => {
    if (op === 8) {
      seen.push('close ' + (body.length ? body.readUInt16BE(0) + ' ' + body.subarray(2) : 'none'));
      socket.end(frame(0x88, body));
    } else if (op < 3) socket.write(frame(0x80 | op, body));
    else seen.push('op ' + op + ' ' + body);
  });
  if (path === '/parts') for (const part of [[1, 'a'], [0x89, 'png'], [0, 'b'], [0x80, 'c']]) socket.write(frame(...part));
  if (path === '/abort') setTimeout(() => socket.destroy(), 20);
  if (path === '/bye') socket.write(frame(0x88, Buffer.from('\x03\xe8server says', 'latin1')));
});
const attempt = (name, use) => {
  try { log(name, use()); }
  catch (error) { log(name, error.name, error.code, error.message, error instanceof DOMException, error instanceof TypeError); }
};
/** All a socket tells until its 'close'. */
const story = (ws, act) => new Promise((done) => {
  const lines = [];
  ws.addEventListener('open', () => { lines.push('open'); act?.(ws); });
  ws.addEventListener('message', (e) => { lines.push('message ' + e.data); ws.close(); });
  ws.addEventListener('error', (e) => lines.push([e.type, e.constructor.name, e.error?.name, e.error?.message, e instanceof Event, e.target === ws].join()));
  ws.addEventListener('close', (e) => { lines.push([e.code, e.reason, e.wasClean].join()); done(lines.join(' | ') + ' ~ ' + seen.splice(0).join()); });
});
server.listen(0, async () => {
  const port = server.address().port;
  const base = 'ws://localhost:' + port;
  const shown = (url) => url.replace(String(port), 'PORT');

  class Mine extends WebSocket {
    own = 1;
    state() { return this.readyState; }
    send(data) { super.send('mine ' + data); }
  }
  const mine = new Mine(base);
  log(mine instanceof Mine, mine instanceof WebSocket, mine instanceof EventTarget, mine.constructor === Mine, mine.own, mine.state());
  log(Object.prototype.toString.call(mine), Object.getPrototypeOf(Mine) === WebSocket, Object.keys(mine));
  await new Promise((done) => {
    mine.onopen = (e) => { log(e.type, e.target === mine, e.currentTarget === mine); mine.send('x'); };
    mine.onmessage = function (e) {
      log(this === mine, e.data, e.target === mine, e instanceof MessageEvent, shown(e.origin), e.lastEventId === '', e.source, e.ports);
      mine.close();
    };
    mine.onclose = (e) => { log(e.code, e.reason === '', e.wasClean, e instanceof CloseEvent, mine.readyState, seen.splice(0)); done(); };
  });

  const ws = new WebSocket(new URL(base + '/x?y'), ['chat', 'v2']);
  log(shown(ws.url), ws.protocol === '', ws.CONNECTING, ws.OPEN, ws.CLOSING, ws.CLOSED, WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED);
  attempt('early send', () => ws.send('x'));
  attempt('binaryType', () => { ws.binaryType = 'arraybuffer'; ws.binaryType = 'nope'; return ws.binaryType; });
  attempt('close code', () => ws.close(1001));
  attempt('close reason', () => ws.close(3000, 'x'.repeat(124)));
  attempt('foreign this', () => WebSocket.prototype.send.call({}, 'x'));
  attempt('getter', () => WebSocket.prototype.readyState);
  attempt('fragment', () => new WebSocket(base + '/#a'));
  attempt('protocols', () => new WebSocket(base, ['a', 'a']));
  const order = [];
  const stop = new AbortController();
  const gone = () => order.push('gone');
  ws.addEventListener('message', () => order.push('first'));
  ws.onmessage = () => order.push('on');
  ws.addEventListener('message', () => order.push('once'), { once: true });
  ws.addEventListener('message', () => order.push('signal'), { signal: stop.signal });
  ws.addEventListener('message', gone);
  ws.removeEventListener('message', gone);
  ws.addEventListener('message', { handleEvent(e) { order.push('object ' + (e.target === ws)); } });
  await new Promise((done) => ws.addEventListener('open', done, { once: true }));
  log(ws.protocol);
  const next = () => new Promise((done) => ws.addEventListener('message', (e) => done(e.data), { once: true }));
  attempt('no data', () => ws.send());
  WebSocket.prototype.send.call(ws, 'by the prototype');
  log(await next(), order.splice(0));
  stop.abort();
  ws.onmessage = () => order.push('on again');
  ws.send('two');
  log(await next(), order.splice(0));
  ws.onmessage = null;
  log(ws.onmessage);
  ws.onmessage = 5;
  log(ws.onmessage);
  ws.binaryType = 'arraybuffer';
  for (const data of [new Uint8Array([1, 2, 3]), new Uint16Array([1, 2, 3]).buffer, new DataView(new ArrayBuffer(5), 1, 2)]) {
    ws.send(data);
    const answer = await next();
    log(answer.constructor === ArrayBuffer, [...new Uint8Array(answer)]);
  }
  ws.binaryType = 'blob';
  ws.send(new Blob(['bl', 'ob']));
  log('buffered', ws.bufferedAmount);
  const blob = await next();
  log(blob instanceof Blob, blob.constructor === Blob, JSON.stringify(blob.type), await blob.text());
  ws.send(12);
  log(await next());
  ws.send('é😀\ud800');
  log(await next());
  ws.send('z'.repeat(60000));
  log('buffered', ws.bufferedAmount);
  log((await next()).length);
  ws.close(3001, 'why é');
  ws.send('after');
  log(ws.readyState, ws.bufferedAmount);
  ws.close();
  await new Promise((done) => ws.addEventListener('close', (e) => { log(e.code, e.reason, e.wasClean, e.target === ws); done(); }));
  log(ws.readyState, seen.splice(0));

  for (const path of ['/refuse', '/drop', '/key', '/parts', '/abort']) log(path, await story(new WebSocket(base + path)));
  log('/headers', await story(new WebSocket(base + '/headers', { headers: { 'x-a': '1', cookie: 'c=1', origin: 'http://o' } }), (ws) => ws.send('sent')));
  const bye = await story(new WebSocket(base + '/bye'));
  log('/bye', bye.slice(0, bye.indexOf('~')));
  log('no protocol', await story(new WebSocket(base, 'chat')));
  log('http:', await story(new WebSocket(base.replace('ws:', 'http:')), (ws) => ws.close()));
  // Privileged, so nobody's; undici refuses some of those, 1 with them, by itself.
  log('nobody listens', await story(new WebSocket('ws://127.0.0.1:2')));
  const plain = http.createServer((req, res) => res.end('plain')).listen(0, async () => {
    log('a server without upgrade', await story(new WebSocket('ws://localhost:' + plain.address().port)));
    plain.close();

    const early = new WebSocket(base);
    for (const type of ['open', 'error', 'close']) early.addEventListener(type, (e) => log('early', type, e.code, e.wasClean));
    early.close(1000, 'early');
    log(early.readyState);
    server.close();
    const Global = WebSocket;
    globalThis.WebSocket = class Own {};
    log(new WebSocket(base) instanceof Global);
  });
});
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  drainCapMs: 10_000,
  setup: { files: { 'websocket.cjs': websocketServer, 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
