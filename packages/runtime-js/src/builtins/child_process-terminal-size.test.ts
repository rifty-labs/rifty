/**
 * The terminal size a child takes is the process's own record (the tty's winsize), never a
 * stream's: Node's child reads the fd, whatever the parent's `process.stdout` became.
 * Node v24.16.0 under a PTY (terminal-tty/inherit): `node-guest-columns-child-size.txt`
 * (a guest's `columns = 5` and a replaced `process.stdout` leave the child at the tty's 100x30).
 */
import { Duplex } from '@riftydev/io';
import { type KernelProcessSpec, publishKernelEntryBootstrap } from '@riftydev/kernel';
import { afterEach, expect, it } from 'vitest';
import { resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { installNodeProcessShim } from '../ipc/install-process.ts';
import type { ChildTerminal } from './child_process-terminal.ts';
import { activeProcessStdio, childTerminalOf, resolveWorkerStdio } from './child_process-worker.ts';
import { setActiveNodeProcessBootstrap } from './process-bootstrap-identity.ts';
import { installOutputStreams } from './process-stdio-writer.ts';
import { applyNodeProcessTerminalBootstrap } from './process.ts';

const originalProcess = (globalThis as { process?: unknown }).process;
afterEach(() => {
  resetKeepalive();
  publishKernelEntryBootstrap(null);
  setActiveNodeProcessBootstrap(null);
  Object.defineProperty(globalThis, 'process', {
    value: originalProcess,
    writable: true,
    configurable: true,
  });
});

function boot(cols: number, rows: number, stdinIsTTY = false) {
  const sink = new MessageChannel();
  const ipc = new MessageChannel();
  const spec: KernelProcessSpec = {
    pid: 2,
    ppid: 1,
    argv: ['node', '/entry.js'],
    env: {},
    cwd: '/workspace',
    stdio: {
      stdout: { write: (bytes) => sink.port1.postMessage(bytes) },
      stderr: { write: (bytes) => sink.port1.postMessage(bytes) },
      stdin: new MessageChannel().port1,
      ipc: ipc.port1,
    },
  };
  const proc = installNodeProcessShim(spec);
  applyNodeProcessTerminalBootstrap(proc, {
    stdinIsTTY,
    stdoutIsTTY: true,
    stderrIsTTY: true,
    cols,
    rows,
  });
  return { proc, ipc };
}

const child = (): ChildTerminal | undefined =>
  childTerminalOf(
    resolveWorkerStdio(['pipe', 'inherit', 'inherit'], activeProcessStdio(), false, false),
  );
const guestStdout = { write: () => true, on() {}, columns: 7, rows: 2 };

it.each([
  ['its output streams installed', (proc: object) => installOutputStreams(proc, Duplex)],
  [
    'a guest object as process.stdout',
    (proc: object) =>
      Object.defineProperty(proc, 'stdout', { configurable: true, value: guestStdout }),
  ],
  [
    'a guest accessor as process.stdout',
    (proc: object) =>
      Object.defineProperty(proc, 'stdout', { configurable: true, get: () => guestStdout }),
  ],
])('a child on the terminal follows its resize after %s', async (_, swap) => {
  const { proc, ipc } = boot(101, 37);
  swap(proc);
  const first = child();
  const heard = new Promise<number[]>((resolve) =>
    first?.onResize?.((cols, rows) => resolve([cols, rows])),
  );
  ipc.port2.postMessage({ kind: 'ipc:tty-resize', cols: 132, rows: 44 });
  expect(await heard).toEqual([132, 44]);
  expect(child()?.bootstrap).toMatchObject({ cols: 132, rows: 44 });
});

it('a child whose fd 0 alone is the terminal follows its resize', async () => {
  const { ipc } = boot(101, 37, true);
  const only = childTerminalOf(
    resolveWorkerStdio(['inherit', 'pipe', 'pipe'], activeProcessStdio(), false, false),
  );
  expect(only?.bootstrap).toMatchObject({ stdinIsTTY: true, stdoutIsTTY: false });
  const heard = new Promise<number[]>((resolve) =>
    only?.onResize?.((cols, rows) => resolve([cols, rows])),
  );
  expect(only?.onResize).toBeDefined();
  ipc.port2.postMessage({ kind: 'ipc:tty-resize', cols: 132, rows: 44 });
  expect(await heard).toEqual([132, 44]);
});

it("a child takes the terminal's size, not the size its parent's stream reports", () => {
  const { proc } = boot(100, 30);
  Object.assign(proc.stdout, { columns: 5, rows: 3 });
  Object.defineProperty(proc, 'stdout', { configurable: true, value: guestStdout });
  expect(child()?.bootstrap).toMatchObject({ cols: 100, rows: 30 });
});
