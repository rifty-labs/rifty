// A process of the project that serves WebSocket upgrades by hand, or holds its port and does not.
import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { REALM, REALM_LOCK_PREFIX } from '../cross-realm/realm-life.ts';
import { createServer as createNetServer } from '../net.ts';
import { portsHoldLoop } from '../registry.ts';
import { createServer } from './server.ts';

const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const accept = (req, socket) => {
  const key = `${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  socket.on('error', () => {}).resume();
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(key).digest('base64')}\r\n\r\n`,
  );
};
const { mode } = workerData;
if (mode === 'unnamed')
  void navigator.locks.request(
    REALM_LOCK_PREFIX + REALM,
    () => new Promise((free) => setTimeout(() => free(parentPort.postMessage('free')), 700)),
  );
const server =
  mode === 'raw'
    ? createNetServer((socket) => socket.destroy())
    : createServer((_req, res) => res.end('page'));
if (mode !== 'plain')
  server.on('upgrade', (req, socket) => {
    if (mode === 'silent') return void parentPort.postMessage('asked');
    if (mode === 'late401') {
      parentPort.postMessage('asked');
      socket.on('error', () => {}).resume();
      // The client is gone: Node's socket still takes the answer.
      socket.on('end', () => {
        const writable = socket.writable;
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.on('close', () => {
          server.close(() => parentPort.postMessage([writable, portsHoldLoop()]));
        });
      });
      return;
    }
    if (mode === '401kept' || mode === '401cut') {
      const length = mode === '401cut' ? 9 : 2;
      socket.on('error', () => {}).resume();
      socket.write(`HTTP/1.1 401 Unauthorized\r\nContent-Length: ${length}\r\n\r\nno`);
      // Never ended here: Node's process is not held by it once its client left.
      socket.on('end', () => {
        server.close();
        parentPort.postMessage(portsHoldLoop());
      });
      return;
    }
    if (mode === '401destroy' || mode === '401exit') {
      const length = mode === '401exit' ? 9 : 2;
      socket.write(
        `HTTP/1.1 401 Unauthorized\r\nContent-Length: ${length}\r\nX-Why: Token\r\n\r\nno`,
      );
      return mode === '401exit' ? process.exit(0) : void socket.destroy();
    }
    accept(req, socket);
    if (mode === 'unref') {
      server.unref();
      parentPort.postMessage([
        portsHoldLoop(),
        socket.unref() && portsHoldLoop(),
        socket.ref() && portsHoldLoop(),
      ]);
    }
    if (mode === 'unread' || mode === 'bye') socket.write(Buffer.from([0x81, 2, 0x68, 0x69]));
    const close = Buffer.from([0x88, 2, 0x0f, 0xa1]);
    if (mode === 'bye') socket.write(close);
    if (mode === 'reply') socket.once('data', () => socket.write(close));
    if (mode === 'exit' || mode === 'unread') process.exit(0);
    if (mode === 'compute') block(60_000);
  });
const late = 4391;
if (mode === 'late') {
  parentPort.once('message', () => server.listen(late, () => parentPort.postMessage('listening')));
  parentPort.postMessage(late);
} else
  server.listen(0, () => {
    const { port } = server.address();
    if (mode !== 'busy') parentPort.postMessage(port);
    // Once the port's lock is held.
    else
      setTimeout(() => {
        parentPort.postMessage(port);
        block(1_500);
      }, 50);
  });
