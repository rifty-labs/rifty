import type { NodeFileProgram } from './node-file-programs.ts';

/**
 * Program code that a listener of rifty's own calls (`ownTarget`): Node calls it from C++, so what it
 * throws is answered before the ticks it queued.
 */
const FAIL = `const fail = (name) => {
  process.nextTick(() => console.log('tick'));
  queueMicrotask(() => console.log('job'));
  throw new Error(name);
};
`;
const HEARD = `process.on('uncaughtException', (e, origin) => console.log('caught', e.message, origin));
`;
const EXIT = `process.on('exit', (code) => console.log('exit', code));
`;

const signalled = (name: string, handler: string): NodeFileProgram => ({
  name: `own-listener-signal-${name}`,
  files: {
    'main.js': `const child = require('node:child_process').spawn(process.execPath, ['child.js']);
let out = '', err = '';
child.stdout.on('data', (data) => { out += data; if (out === 'up\\n') child.kill('SIGTERM'); });
child.stderr.on('data', (data) => { err += data; });
child.on('close', (code) => { console.log(code, out); console.error(err); });
`,
    'child.js': `${FAIL}${handler}${EXIT}const hold = setInterval(() => {}, 1000);
process.once('SIGTERM', () => { clearInterval(hold); fail('signal'); });
console.log('up');
`,
  },
  argv: ['main.js'],
});
/** Children: COI only. */
export const signalListenerPrograms: readonly NodeFileProgram[] = [
  signalled('heard', HEARD),
  signalled('fatal', ''),
];

/** `where`: whose listener throws, at the upgrade itself or at the first frame after it. */
const upgraded = (where: string): NodeFileProgram => ({
  name: `own-listener-upgrade-${where}`,
  files: {
    'main.js': `${FAIL}${HEARD}const http = require('node:http');
const where = '${where}';
const throws = () => { setImmediate(() => process.exit()); fail(where); };
const accept = require('node:crypto').createHash('sha1')
  .update('dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
const server = http.createServer().on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  if (where === 'server') throws();
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n' +
    'Sec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  if (where === 'server-data') socket.on('data', throws);
  setTimeout(() => socket.write(Buffer.from([0x81, 1, 0x61])), 50);
}).listen(0, () => {
  const req = http.request({ port: server.address().port, headers: { Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
  req.on('error', () => {}).on('upgrade', (res, socket) => {
    socket.on('error', () => {});
    if (where === 'client') throws();
    if (where === 'client-data') socket.on('data', throws);
    socket.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x61]));
  }).end();
});
`,
  },
  argv: ['main.js'],
});
export const upgradeListenerPrograms: readonly NodeFileProgram[] = [
  'server',
  'server-data',
  'client',
  'client-data',
].map(upgraded);

/**
 * A message of the bridge that finds a tick waiting: the browser runs `tick`'s promise job before
 * rifty's listener, whose turn then comes after the browser is done with the event.
 */
const late = (client: string): NodeFileProgram => ({
  name: `own-listener-late-${client}`,
  files: {
    'main.js': `const tick = () => Promise.resolve().then(() => process.nextTick(() => {}));
const add = EventTarget.prototype.addEventListener;
EventTarget.prototype.addEventListener = function (type, ...rest) {
  if (type === 'message') add.call(this, type, tick);
  return add.call(this, type, ...rest);
};
const http = require('node:http');
const end = (what) => { console.log(what); process.exit(); };
const server = http.createServer().on('upgrade', (req, socket) => {
  const accept = require('node:crypto').createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.on('error', () => {}).on('end', () => end('server: the client is gone'));
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n' +
    'Sec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  socket.on('data', () => socket.write(Buffer.from([0x81, 1, 0x62])));
}).listen(0, () => {
  const { port } = server.address();
  if ('${client}' === 'websocket') {
    const ws = new WebSocket('ws://localhost:' + port);
    ws.onopen = () => ws.send('a');
    ws.onmessage = ({ data }) => end(data);
    return;
  }
  const headers = { Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
  http.request({ port, headers }).on('upgrade', (res, socket) => {
    socket.on('data', (data) => end(data.toString('hex')));
    socket.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x61]));
  }).end();
});
`,
  },
  argv: ['main.js'],
});
export const lateListenerPrograms: readonly NodeFileProgram[] = [
  ...['request', 'websocket'].map(late),
  {
    // The waiting tick itself gives the request up: the answer put off behind it finds its channels closed.
    name: 'own-listener-late-given-up',
    files: {
      'main.js': `const http = require('node:http');
const { rifty } = process.versions;
const giveUp = () => request.destroy();
const add = EventTarget.prototype.addEventListener;
if (rifty) EventTarget.prototype.addEventListener = function (type, ...rest) {
  if (type === 'message') add.call(this, type, ({ data }) => {
    if (data?.type === 'open-ack') Promise.resolve().then(() => process.nextTick(giveUp));
  });
  return add.call(this, type, ...rest);
};
let request;
const server = http.createServer().on('upgrade', (req, socket) => {
  socket.on('error', () => {});
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n' +
    'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\\r\\n\\r\\n');
  if (!rifty) giveUp();
}).listen(0, () => {
  const headers = { Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': 13, 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
  request = http.request({ port: server.address().port, headers })
    .on('upgrade', () => console.log('upgraded'))
    .on('error', ({ code }) => console.log(code))
    .on('close', () => { console.log('close'); setTimeout(() => process.exit(), 50); });
  request.end();
});
`,
    },
    argv: ['main.js'],
  },
  {
    name: 'late-listener-sealed-event',
    files: {
      'main.js': `'use strict';
const from = new BroadcastChannel('sealed'), to = new BroadcastChannel('sealed');
if (process.versions.rifty)
  to.addEventListener('message', () => Promise.resolve().then(() => process.nextTick(() => {})));
to.addEventListener('message', (event) => {
  const { composedPath } = event;
  event.composedPath = composedPath;
  console.log(event.composedPath === composedPath, Object.isSealed(Object.seal(event)));
});
to.addEventListener('message', (event) => {
  console.log(event.data);
  setImmediate(() => {
    console.log(event.currentTarget, event.eventPhase, event.composedPath());
    from.close();
    to.close();
  });
});
from.postMessage(1);
`,
    },
    argv: ['main.js'],
  },
  {
    // The program's own listener. Node runs no job between two listeners: there no tick can wait, and
    // the one that reads is the first. A second one Node shows the fields cleared (compat `process.md`).
    name: 'late-listener-event',
    files: {
      'main.js': `const read = (event) => [event.currentTarget === to, event.eventPhase,
  event.composedPath().map((target) => target === to)];
const from = new BroadcastChannel('late'), to = new BroadcastChannel('late');
if (process.versions.rifty)
  to.addEventListener('message', () => Promise.resolve().then(() => process.nextTick(() => {})));
to.addEventListener('message', function (event) {
  console.log(this === to, ...read(event));
  setImmediate(() => {
    console.log('after', ...read(event));
    from.close();
    to.close();
  });
});
from.postMessage(1);
`,
    },
    argv: ['main.js'],
  },
];
