import { setTimeout as hostTurn } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import './index.ts';
import { spawn } from './child_process.ts';
import fs from './fs.ts';
import { setActiveNodeProcessBootstrap } from './process-bootstrap-identity.ts';
import { NodeProcess } from './process.ts';

// The root program's own 'data' listener of a 'pipe' throws: the root answers, as on `main` and in Node (B44 gives a nested
// parent's throw to that parent: parity `child_process/same-realm-reader-throws`; keeps the root's).
// Node 24.16.0's answer, 20 of 20 runs each, and Chromium's: browser-unit `same-realm-pipe-exit-output`, rows `throws root`.
const PRINTS = {
  tick: "process.nextTick(() => console.log('a'));",
  timer: "setTimeout(() => console.log('a'), 5);",
  immediate: "setImmediate(() => console.log('a'));",
};
const ON_CHILD =
  "process.on('uncaughtException', (e) => { console.error('CHILD got ' + e.message); process.exit(9); });";

afterEach(() => setActiveNodeProcessBootstrap(null));

it.each(
  Object.entries(PRINTS).flatMap(([when, prints]) =>
    ['', ON_CHILD].map((handler) => [when, handler ? 'its own handler' : 'none', handler + prints]),
  ),
)("is the root's: a child that prints in its %s, with %s", async (_when, _handler, program) => {
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  const got: unknown[] = [];
  root.on('uncaughtException', (error: unknown) => got.push((error as Error).message));
  fs.writeFileSync('/reader-throws.js', program);
  const child = spawn('node', ['/reader-throws.js']);
  let err = '';
  child.stderr.on('data', (chunk: unknown) => {
    err += chunk;
  });
  child.stdout.once('data', () => {
    throw new Error('boom');
  });
  child.on('close', (code: unknown, signal: unknown) => got.push([code, signal, err]));
  await vi.waitFor(() => expect(got).toHaveLength(2));
  await hostTurn(5);
  expect(got).toEqual(['boom', [0, null, '']]);
});
