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
