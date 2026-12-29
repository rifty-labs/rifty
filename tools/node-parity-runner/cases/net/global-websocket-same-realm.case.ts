/** A child that shares its parent's realm: its global `WebSocket` ends with it, whatever it was at. */
import type { ParityCase } from '../../src/types.ts';
import { websocketServer } from './websocket-server.ts';

const child = String.raw`
const [, , port, role] = process.argv;
const ws = new WebSocket('ws://127.0.0.1:' + port + '/' + role);
ws.onopen = () => {
  console.log('open');
  if (role === 'talk') ws.close(3000, 'done');
  if (role === 'exit') process.exit(3);
  if (role === 'killed') process.send('ready');
};
ws.onclose = ({ code, reason }) => { console.log('close', code, reason); process.send?.('closed'); };
if (role === 'now') process.exit(1);
// The connection alone holds this one.
process.channel.unref();
`;

const program = String.raw`
const { fork } = require('node:child_process');
const { accept, frame } = require('./websocket.cjs');
const ended = new Set();
const server = require('node:http').createServer().on('upgrade', (req, socket) => {
  accept(req, socket, (op, body) => op === 8 && socket.end(frame(0x88, body)));
  socket.on('end', () => { ended.add(req.url); socket.end(); });
});
const run = (role) => new Promise((done) => {
  const child = fork('child.cjs', [String(server.address().port), role], { silent: true });
  const lines = [];
  child.stdout.on('data', (chunk) => lines.push(String(chunk).trim()));
  child.stderr.on('data', (chunk) => lines.push(String(chunk)));
  child.on('message', (message) => { lines.push('told ' + message); if (message === 'ready') child.kill('SIGKILL'); });
  child.on('close', (code, signal) => done(console.log(role, code, signal, lines.sort())));
});
server.listen(0, '127.0.0.1', async () => {
  for (const role of ['now', 'talk', 'exit', 'killed']) await run(role);
  // No connection is left to wait for.
  server.close(() => console.log('closed', [...ended].filter((url) => url !== '/now')));
});
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: {
    files: { 'websocket.cjs': websocketServer, 'child.cjs': child, 'program.cjs': program },
  },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
