/**
 * A Worker child that inherits stdin (fork's default stdio) reads the parent's
 * input the way Node's shared fd does: the parent's own stdin stays unread and
 * does not hold the parent, before or after the child closes. Node v24.16.0
 * oracle: evidence §Inherited stdin.
 */
import { EventEmitter, Readable, Writable } from '@riftydev/io';
import type { KernelProcessSpec } from '@riftydev/kernel';
import { WorkerInput } from '@riftydev/kernel/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activeRefs, resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { installNodeProcessShim } from '../ipc/install-process.ts';
import {
  activeProcessStdio,
  childTerminalOf,
  forwardWorkerStdio,
  resolveWorkerStdio,
} from './child_process-worker.ts';
import { setActiveNodeProcessBootstrap } from './process-bootstrap-identity.ts';
import { inheritedStdin, ownForwardedStdin } from './process-stdin-inherit.ts';
import { markTty } from './process-stdin-reader.ts';

import { installRootStreams } from './process-streams.ts';
import { riftyProcess } from './process.ts';
import { STDIN_FD, type StdinFdSource } from './stdio-fd-source.ts';

const originalProcess = (globalThis as { process?: unknown }).process;

afterEach(() => {
  resetKeepalive();
  setActiveNodeProcessBootstrap(null);
  Object.defineProperty(globalThis, 'process', {
    value: originalProcess,
    writable: true,
    configurable: true,
  });
});

function spec(stdin: MessagePort): KernelProcessSpec {
  const sink = new MessageChannel();
  return {
    pid: 2,
    ppid: 1,
    argv: ['node', '/main.cjs'],
    env: {},
    cwd: '/workspace',
    stdio: {
      stdout: { write: (bytes) => sink.port1.postMessage(bytes) },
      stderr: { write: (bytes) => sink.port1.postMessage(bytes) },
      stdin,
      ipc: new MessageChannel().port1,
    },
  };
}

/** The Worker child's side of `forwardWorkerStdio`: its real kernel input, read as it polls. */
function workerChild(): {
  handle: Parameters<typeof forwardWorkerStdio>[0] & Pick<EventEmitter, 'emit'>;
  input: WorkerInput;
} {
  const input = new WorkerInput(() => {});
  const handle = Object.assign(new EventEmitter(), {
    stdout: () => new Readable({ read() {} }),
    stderr: () => new Readable({ read() {} }),
    // The kernel's stdin pipe: writes and its end reach the child's input.
    stdin: () =>
      new Writable({
        write(chunk: Uint8Array, _encoding: unknown, done: (error?: Error | null) => void) {
          input.write(chunk, done);
        },
        final(done: () => void) {
          input.end();
          done();
        },
      }),
    attachStdin: input.attach.bind(input),
  });
  return { handle, input };
}

/** Each posted message takes at most one loop turn, on a loaded machine too; no row chains more than two. */
async function tick(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
}

describe('fork child inheriting stdin', () => {
  it.each(['exit', 'close'])(
    'releases inherited input without holding the parent on %s',
    async (event) => {
      const terminal = new MessageChannel();
      const parent = installNodeProcessShim(spec(terminal.port1));
      const child = workerChild();
      forwardWorkerStdio(
        child.handle,
        resolveWorkerStdio(undefined, activeProcessStdio(), true, false),
      );

      terminal.port2.postMessage('typed');
      await tick();
      expect(child.input.read(100, false)).toBeNull(); // its first read: the demand
      await tick();
      expect(new TextDecoder().decode(child.input.read(100, false) as Uint8Array)).toBe('typed');
      expect(activeRefs()).toBe(0);

      expect(child.input.read(100, false)).toBeNull(); // a read in flight at its end
      await tick();
      expect(activeRefs()).toBe(0); // a child's read never holds the parent
      child.handle.emit(event, 0, null);
      terminal.port2.postMessage('after-close');
      await tick();
      expect(child.input.read(100, false)).toBeNull();
      expect(activeRefs()).toBe(0);

      // Unread input waits for the parent's own reader, as in the fd.
      const later = new Promise((resolve) => parent.stdin.once('data', resolve));
      expect(String(await later)).toBe('after-close');
    },
  );

  // Node's poll moves nothing: what a child only polled is its parent's to read.
  it('gives a parent the bytes its child polled and did not read', async () => {
    const terminal = new MessageChannel();
    const parent = installNodeProcessShim(spec(terminal.port1));
    const child = workerChild();
    forwardWorkerStdio(
      child.handle,
      resolveWorkerStdio(undefined, activeProcessStdio(), true, false),
    );
    terminal.port2.postMessage('abcdef');
    await tick();
    expect((await child.input.read(100, true, true))!.length).toBe(6);
    expect(new TextDecoder().decode((await child.input.read(1, false))!)).toBe('a');
    child.handle.emit('exit', 0, null);
    const rest = new Promise((resolve) => parent.stdin.once('data', resolve));
    expect(String(await rest)).toBe('bcdef');
  });

  // Declared (ADR-0619): the parent closing its fd 0 ends an inheriting child's input (Node: the
  // child's fd stays open).
  it("ends the child's input when the parent closes its fd 0 mid-read", async () => {
    const terminal = new MessageChannel();
    const parent = installNodeProcessShim(spec(terminal.port1));
    const child = workerChild();
    forwardWorkerStdio(
      child.handle,
      resolveWorkerStdio(undefined, activeProcessStdio(), true, false),
    );
    expect(child.input.read(100, false)).toBeNull(); // a read in flight
    await tick();
    (Reflect.get(parent.stdin, STDIN_FD) as StdinFdSource).close();
    await tick();
    expect(child.input.read(100, false)).toEqual(new Uint8Array()); // EOF
  });

  // A production realm runs the process (pre-entry bundle) and child_process
  // (node-entry bundle) from separate runtime-js copies: the hook key must be
  // the registered one, or the fork falls back to a 'data' listener that holds
  // the parent forever (tests/e2e-prod/worker-stdio-exec-argv.spec.ts).
  it("finds the inherit hook another runtime-js copy's process installed", () => {
    const hook = { read: async () => null };
    const otherCopyStdin = {};
    Object.defineProperty(otherCopyStdin, Symbol.for('rifty.runtime-js.process-stdin-inherit.v2'), {
      value: hook,
    });
    expect(inheritedStdin(otherCopyStdin)).toBe(hook);
  });
});

it('a hidden stdin reports errors other than a broken pipe to its owner', async () => {
  const target = new Writable();
  const failure = Object.assign(new Error('write failed'), { code: 'EIO' });
  const events: unknown[] = [];
  ownForwardedStdin(
    target,
    () => events.push('stop'),
    (error) => events.push(error),
  );
  const closed = new Promise<void>((resolve) => target.once('close', () => resolve()));
  target.destroy(failure);
  await closed;
  expect(events).toEqual(['stop', failure]);
});

it.each(['end', 'destroy'] as const)(
  'drops a late chunk and settles the pump after %s',
  async (close) => {
    const target = new Writable();
    const events: unknown[] = [];
    const input = ownForwardedStdin(
      target,
      () => events.push('stop'),
      (error) => events.push(error),
    );
    target[close]();
    input.write('late', () => events.push('done'));
    input.end();
    await tick();
    expect(events).toEqual(['stop', 'done']);
  },
);

it.each(['EIO', 'EPIPE'])('owns the callback and trailing error once for %s', async (code) => {
  const failure = Object.assign(new Error('write failed'), { code });
  const target = new Writable({
    write(_chunk, _encoding, callback) {
      callback(failure);
    },
  });
  const events: unknown[] = [];
  const input = ownForwardedStdin(
    target,
    () => events.push('stop'),
    (error) => events.push(error),
  );
  const closed = new Promise<void>((resolve) => target.once('close', () => resolve()));
  input.write('data', () => events.push('done'));
  await closed;
  expect(events).toEqual(code === 'EIO' ? ['stop', failure, 'done'] : ['stop', 'done']);
});

// Node 24.16.0 with an open writer: removeAllListeners queues a resume
// after pause. Only destroy releases the pipe, even without a close listener.
it.each(['pause', 'destroy', 'pause+destroy'] as const)(
  'owns stdin after listener cleanup and %s',
  async (stop) => {
    const terminal = new MessageChannel();
    try {
      const proc = installNodeProcessShim(spec(terminal.port1));
      installRootStreams(proc);
      const input = proc.stdin as unknown as import('node:stream').Readable;
      input.on('data', () => {});
      await tick();
      expect(activeRefs()).toBe(1);
      input.removeAllListeners();
      if (stop !== 'destroy') input.pause();
      if (stop !== 'pause') input.destroy();
      await tick();
      expect(activeRefs()).toBe(stop === 'pause' ? 1 : 0);
      input.destroy();
      expect(activeRefs()).toBe(0);
    } finally {
      installRootStreams(riftyProcess);
      terminal.port1.close();
      terminal.port2.close();
    }
  },
);

it.each(['data', 'resume'])('releases a queued %s followed immediately by pause', async (op) => {
  const terminal = new MessageChannel();
  try {
    const proc = installNodeProcessShim(spec(terminal.port1));
    installRootStreams(proc);
    const input = proc.stdin;
    if (op === 'data') input.on('data', () => {});
    else input.resume();
    input.pause();
    await tick();
    expect(activeRefs()).toBe(0);
  } finally {
    installRootStreams(riftyProcess);
    terminal.port1.close();
    terminal.port2.close();
  }
});

it('stops a refill when a data handler schedules pause on the next tick', async () => {
  const terminal = new MessageChannel();
  try {
    const proc = installNodeProcessShim(spec(terminal.port1));
    installRootStreams(proc);
    const input = proc.stdin;
    const chunks: string[] = [];
    const queued = new Promise<void>((resolve) => {
      terminal.port1.addEventListener('message', (event) => {
        if (event.data === 'def') resolve();
      });
    });
    terminal.port2.postMessage('abc');
    terminal.port2.postMessage('def');
    await queued;
    const paused = new Promise<void>((resolve) => {
      input.on('data', (b) => {
        chunks.push(String(b));
        if (chunks.length === 1)
          proc.nextTick(() => {
            input.pause();
            proc.nextTick(() => resolve());
          });
      });
    });
    await paused;
    await tick();
    expect(activeRefs()).toBe(0);
    expect(chunks).toEqual(['abc']);
    const next = new Promise((resolve) => input.once('data', resolve));
    input.resume();
    expect(String(await next)).toBe('def');
    (input as unknown as import('node:stream').Readable).destroy();
  } finally {
    installRootStreams(riftyProcess);
    terminal.port1.close();
    terminal.port2.close();
  }
});

it.each(['microtask', 'read2', 'nested', 'read-microtask', 'second'])(
  'stops before queued bytes can refill after %s pause',
  async (op) => {
    const terminal = new MessageChannel();
    try {
      const proc = installNodeProcessShim(spec(terminal.port1));
      installRootStreams(proc);
      const input = proc.stdin;
      const queued = new Promise<void>((resolve) => {
        terminal.port1.addEventListener('message', () => resolve(), { once: true });
      });
      terminal.port2.postMessage('abc');
      await queued;
      if (op === 'microtask') {
        input.on('data', () => {});
        queueMicrotask(() => input.pause());
      } else if (op === 'nested') {
        input.resume();
        proc.nextTick(() => queueMicrotask(() => input.pause()));
      } else if (op === 'second') {
        input.resume();
        input.pause();
        await tick();
        input.resume();
        input.pause();
      } else {
        expect(input.read(2)).toBeNull();
        if (op === 'read2') input.pause();
        else queueMicrotask(() => input.pause());
      }
      await tick();
      expect(activeRefs()).toBe(0);
      const data = new Promise((resolve) => input.once('data', resolve));
      input.resume();
      expect(String(await data)).toBe('abc');
      (input as unknown as import('node:stream').Readable).destroy();
    } finally {
      installRootStreams(riftyProcess);
      terminal.port1.close();
      terminal.port2.close();
    }
  },
);

it('keeps an open writer live when a readable listener actually drains stdin', async () => {
  const terminal = new MessageChannel();
  try {
    const proc = installNodeProcessShim(spec(terminal.port1));
    installRootStreams(proc);
    const input = proc.stdin as unknown as import('node:stream').Readable;
    const drained = new Promise<string>((resolve) => {
      input.on('readable', () => {
        let chunk = input.read();
        while (chunk !== null) {
          resolve(String(chunk));
          chunk = input.read();
        }
      });
    });
    terminal.port2.postMessage('abc');
    expect(await drained).toBe('abc');
    await tick();
    expect(activeRefs()).toBe(1);
    input.destroy();
    await tick();
    expect(activeRefs()).toBe(0);
  } finally {
    installRootStreams(riftyProcess);
    terminal.port1.close();
    terminal.port2.close();
  }
});

// Node's spawn with stdin 'pipe' never reads `process.stdin`; a child on the terminal's
// outputs takes the mode channel from the process, not from a guest-replaceable getter.
it('a child on the terminal outputs takes the mode channel without reading process.stdin', () => {
  const terminal = new MessageChannel();
  try {
    const proc = installNodeProcessShim(spec(terminal.port1));
    const post = vi.fn();
    markTty(
      proc,
      { stdinIsTTY: true, stdoutIsTTY: true, stderrIsTTY: true, cols: 80, rows: 24 },
      post,
    );
    Object.defineProperty(proc, 'stdin', {
      configurable: true,
      get() {
        throw new Error('guest stdin getter');
      },
    });
    const plan = resolveWorkerStdio(
      ['pipe', 'inherit', 'inherit'],
      activeProcessStdio(),
      false,
      false,
    );
    const child = childTerminalOf(plan);
    expect(child?.bootstrap).toMatchObject({
      stdinIsTTY: false,
      stdoutIsTTY: true,
      stderrIsTTY: true,
    });
    child?.post?.(true);
    expect(post).toHaveBeenLastCalledWith({ kind: 'control:tty-mode', raw: true });
  } finally {
    terminal.port1.close();
    terminal.port2.close();
  }
});

// Node decides by fd, never through the process's stream getters (node-stdout-getter-spawn.txt).
it.each([
  ['stderr only', ['pipe', 'pipe', 'inherit'], [false, false, true]],
  ['its own streams passed', ['own', 'own', 'inherit'], [true, true, true]],
] as const)(
  'a child on the terminal by %s takes it without reading the stream getters',
  (_, shape, ttys) => {
    const terminal = new MessageChannel();
    try {
      const proc = installNodeProcessShim(spec(terminal.port1));
      markTty(
        proc,
        { stdinIsTTY: true, stdoutIsTTY: true, stderrIsTTY: true, cols: 80, rows: 24 },
        vi.fn(),
      );
      const own = [proc.stdin, proc.stdout];
      for (const name of ['stdin', 'stdout', 'stderr'])
        Object.defineProperty(proc, name, {
          configurable: true,
          get() {
            throw new Error(`guest ${name} getter`);
          },
        });
      const stdio = shape.map((kind, fd) => (kind === 'own' ? own[fd] : kind));
      const child = childTerminalOf(
        resolveWorkerStdio(stdio as never, activeProcessStdio(), false, false),
      );
      expect(child?.bootstrap).toMatchObject({
        stdinIsTTY: ttys[0],
        stdoutIsTTY: ttys[1],
        stderrIsTTY: ttys[2],
      });
    } finally {
      terminal.port1.close();
      terminal.port2.close();
    }
  },
);
