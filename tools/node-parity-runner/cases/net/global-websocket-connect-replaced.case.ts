/**
 * The global `WebSocket` connects through a program's own `net.Socket.prototype.connect`, which counts,
 * lets through, refuses or answers from the socket's `_handle`, and past its `http.request`.
 */
import type { ParityCase } from '../../src/types.ts';
import { websocketServer } from './websocket-server.ts';

const program = String.raw`
const http = require('node:http');
const net = require('node:net');
const { createHash } = require('node:crypto');
const { accept, frame } = require('./websocket.cjs');
const own = net.Socket.prototype.connect;
let hits = 0;
let port;
const server = http.createServer().on('upgrade', (req, socket) => {
  hits++;
  accept(req, socket, (op, body) => socket.end(frame(0x88, body)));
  socket.write(frame(0x81, 'real'));
});
const log = [];
const intercept = (answer) => {
  net.Socket.prototype.connect = function (...args) {
    const socket = this;
    socket.prependOnceListener('connectionAttempt', () => {
      const handle = socket._handle;
      const { connect } = handle;
      handle.connect = handle.connect6 = (req, address, to) => {
        log.push('handle ' + [address, to === port]);
        const reply = answer();
        if (reply === undefined) return connect.call(handle, req, address, to);
        if (reply instanceof Error) return void process.nextTick(() => socket.destroy(reply));
        // The handle has no connection: Node would hear EBADF and ENOTCONN from it.
        handle.setTypeOfService &&= undefined;
        handle.readStart = handle.readStop = () => 0;
        let text = '';
        let open = false;
        socket._writeGeneric = (writev, data, encoding, done) => {
          const parts = writev && Array.isArray(data) ? data : [{ chunk: data, encoding }];
          for (const { chunk, encoding } of parts) {
            const bytes = Buffer.from(chunk, encoding);
            if (!open) text += bytes.toString('latin1');
            else {
              log.push('frame ' + (bytes[0] & 15));
              setImmediate(() => { socket.push(frame(0x88, Buffer.from([3, 232]))); socket.push(null); });
            }
          }
          if (!open && text.includes('\r\n\r\n')) {
            open = true;
            setImmediate(() => socket.push(reply(text)));
          }
          done();
        };
        socket._final = (done) => { done(); socket.push(null); };
        setImmediate(() => req.oncomplete(0, handle, req, true, true));
        return 0;
      };
    });
    return own.apply(this, args);
  };
};
/** The 101 and the first frame in one piece. */
const mocked = (text) => {
  const key = /sec-websocket-key: (.*)\r/i.exec(text)[1];
  const hash = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const head = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + hash + '\r\n\r\n';
  return Buffer.concat([Buffer.from(head), frame(0x81, 'mocked')]);
};
const row = (name, host = '127.0.0.1') => new Promise((done) => {
  const ws = new WebSocket('ws://' + host + ':' + port);
  const before = hits;
  const lines = [];
  ws.onopen = () => lines.push('open');
  ws.onmessage = ({ data }) => { lines.push(data); ws.close(); };
  ws.onerror = () => lines.push('error');
  ws.onclose = ({ code }) => done(console.log(name, ...lines, code, 'asked the server:', hits - before, log.splice(0)));
});
server.listen(0, async () => {
  ({ port } = server.address());
  await row('own');
  net.Socket.prototype.connect = function (...args) {
    log.push('connect');
    return own.apply(this, args);
  };
  await row('counts');
  await row('counts, a name', 'localhost');
  intercept(() => undefined);
  await row('lets through');
  intercept(() => Object.assign(new Error('not from here'), { code: 'ENETUNREACH' }));
  await row('refuses');
  intercept(() => mocked);
  await row('answers');
  net.Socket.prototype.connect = own;
  http.request = () => { throw new Error('asked http.request'); };
  await row('put back');
  server.close();
  // The address is the socket's only.
  await fetch('ws://127.0.0.1:' + port).catch(({ name, message, cause }) => console.log(name, message, cause.message));
});
`;

/** Of a realm of its own: `WebSocket` is rifty's there. */
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'websocket.cjs': websocketServer, 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
