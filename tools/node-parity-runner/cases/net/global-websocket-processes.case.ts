/** The global `WebSocket` to a server in another process: who holds whom, and how each ends. */
import type { ParityCase } from '../../src/types.ts';
import { websocketServer } from './websocket-server.ts';

const server = String.raw`
const { accept, frame } = require('./websocket.cjs');
const server = require('node:http').createServer().on('upgrade', (req, socket) => {
  const lines = [];
  accept(req, socket, (op, body) => {
    lines.push(op === 8 ? 'close ' + (body.length ? body.readUInt16BE(0) + ' ' + body.subarray(2) : 'none') : 'op ' + op + ' ' + [...body]);
    if (op === 8) { if (!socket.writableEnded) socket.end(frame(0x88, body)); }
    else socket.write(frame(0x80 | op, body));
  });
  // Not of an exit: a Node 24 host keeps the lock of a Worker that called process.exit() (tests/browser-unit/global-websocket.spec.ts has it).
  if (/talk|held/.test(req.url)) socket.on('end', () => { lines.push('end'); process.send(req.url + ': ' + lines.join()); });
  if (req.url === '/held') setTimeout(() => socket.end(frame(0x88, [3, 232])), 300);
});
process.on('message', () => { server.close(); process.disconnect(); });
server.listen(0, () => process.send(server.address().port));
`;

const client = String.raw`
const [, , port, role] = process.argv;
const Global = WebSocket;
// The first use comes after a program replaced its globals, as a test's DOM does.
if (role === 'talk')
  for (const name of ['WebSocket', 'EventTarget', 'MessageEvent', 'CloseEvent', 'DOMException', 'AbortController'])
    globalThis[name] = class Own {};
const ws = new Global('ws://127.0.0.1:' + port + '/' + role);
let messages = 0;
ws.onopen = () => {
  console.log('open');
  if (role === 'talk') { ws.send('hé'); ws.send(new Uint8Array([1, 2, 3])); }
  if (role === 'exit') { ws.send('last'); setTimeout(() => process.exit(3), 100); }
  if (role === 'throw') setTimeout(() => { throw new Error('boom'); }, 50);
};
ws.onmessage = ({ data }) => {
  console.log(typeof data === 'string' ? data : data instanceof Blob);
  if (role === 'talk' && ++messages === 2) ws.close(3000, 'done');
};
ws.onclose = ({ code, reason, wasClean }) => console.log('close', code, reason, wasClean);
process.on('exit', (code) => console.log('exit', code));
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 5,
  drainCapMs: 10_000,
  setup: {
    files: { 'websocket.cjs': websocketServer, 'server.cjs': server, 'client.cjs': client },
  },
  code: `
    const { fork } = require('node:child_process');
    const server = fork('server.cjs');
    let port;
    const roles = ['talk', 'held', 'exit', 'throw'];
    const next = () => {
      const role = roles.shift();
      if (role === undefined) return server.send('stop');
      const client = fork('client.cjs', [String(port), role], { silent: true });
      let output = '';
      const told = /talk|held/.test(role);
      let left = told ? 2 : 1;
      const done = () => { if (--left === 0) { console.log(output); next(); } };
      client.stdout.on('data', (chunk) => { output += chunk; });
      client.on('close', (code) => { output += role + ' ' + code; done(); });
      if (told) server.once('message', (line) => { console.log(line); done(); });
    };
    server.once('message', (listening) => { port = listening; next(); });
    server.on('exit', (code) => console.log('server exit ' + code));
  `,
};

export default c;
