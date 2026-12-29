/**
 * A closed global `WebSocket` goes with a GC while its process lives on, in a child that shares its parent's
 * realm too: that child's end is a signal of the parent's, which must not keep the socket.
 */
import { setFlagsFromString } from 'node:v8';
import { expect, it, vi } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';
import { websocketServer } from './websocket-server.ts';

// V8's flags are the process's: the case Worker's realm gets `gc` too.
setFlagsFromString('--expose-gc');

const child = String.raw`
let gone = 0;
const registry = new FinalizationRegistry(() => gone++);
let left = 10;
// Each from a timer: what a listener of the last one opens is the parent's (backlog same-realm-child-async-throw-ownership).
const next = () => {
  if (left-- === 0) return collect(5);
  const ws = new WebSocket('ws://127.0.0.1:' + process.argv[2]);
  registry.register(ws);
  ws.onopen = () => ws.close();
  ws.onclose = () => setTimeout(next, 0);
};
const collect = (times) => {
  gc();
  if (times > 0) return setTimeout(collect, 0, times - 1);
  // The last one may still be on a stack.
  console.log(gone >= 9 ? 'collected' : 'kept ' + (10 - gone));
};
next();
`;

const program = String.raw`
const { fork } = require('node:child_process');
const { accept, frame } = require('./websocket.cjs');
const server = require('node:http').createServer().on('upgrade', (req, socket) =>
  accept(req, socket, (op, body) => op === 8 && socket.end(frame(0x88, body))));
server.listen(0, '127.0.0.1', () => {
  const child = fork('child.cjs', [String(server.address().port)], { silent: true });
  child.stdout.on('data', (chunk) => console.log(String(chunk).trim()));
  child.on('close', (code) => { console.log(code); server.close(); });
});
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  drainCapMs: 10_000,
  setup: {
    files: { 'websocket.cjs': websocketServer, 'child.cjs': child, 'program.cjs': program },
  },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

it('a closed socket is not kept by its living process', { timeout: 90_000 }, async () => {
  const out = 'collected\n0\nexit 0';
  vi.stubEnv('NODE_OPTIONS', [process.env.NODE_OPTIONS, '--expose-gc'].filter(Boolean).join(' '));
  const node = await runInNode(c).finally(() => vi.unstubAllEnvs());
  expect(node.trim()).toBe(out);
  expect((await runInRifty(c)).trim()).toBe(out);
});
