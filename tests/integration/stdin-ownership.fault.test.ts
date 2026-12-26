import { describe, expect, it } from 'vitest';
import { Duplex } from '../../packages/io/src/index.ts';
import type { KernelStdioInputReader } from '../../packages/kernel/src/shared-globals.ts';
import { WorkerInput } from '../../packages/kernel/src/worker-stdin.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/builtins/child_process-commands.ts';
import { withChildParent } from '../../packages/runtime-js/src/builtins/child_process-worker.ts';
import { spawn } from '../../packages/runtime-js/src/builtins/child_process.ts';
import { inheritedStdin } from '../../packages/runtime-js/src/builtins/process-stdin-inherit.ts';
import {
  installInputStream,
  makeStdinReader,
} from '../../packages/runtime-js/src/builtins/process-stdin-reader.ts';
import { installRootStreams } from '../../packages/runtime-js/src/builtins/process-streams.ts';
import { riftyProcess } from '../../packages/runtime-js/src/builtins/process.ts';
import {
  STDIN_FD,
  type StdinFdSource,
} from '../../packages/runtime-js/src/builtins/stdio-fd-source.ts';
import { queueIoCompletion } from '../../packages/runtime-js/src/builtins/timers.ts';
import { activeRefs } from '../../packages/runtime-js/src/internal/event-loop-keepalive.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';

const turn = () => new Promise<void>((resolve) => queueIoCompletion(resolve));
const abc = new TextEncoder().encode('abc');
const text = (bytes: Uint8Array | null) =>
  bytes === null ? 'end' : new TextDecoder().decode(bytes);

/** One read of an inheriting child on `input`, as its kernel input asks. */
function childRead(input: unknown, length = 100, signal = new AbortController().signal) {
  return inheritedStdin(input)!.read(signal, length).then(text);
}

// Pause in the gap between a real ready notification and the pending I/O turn.
// WorkerInput.read returns a promise only on a blocking read. These are nonblocking.
function fixture(pull: boolean) {
  installRootStreams(riftyProcess);
  const { port1, port2 } = new MessageChannel();
  const pipe = new WorkerInput(() => port2.postMessage({ kind: 'stdin:ready' }));
  const reader = makeStdinReader(port1, false, pull ? (pipe as KernelStdioInputReader) : undefined);
  const proc = { stdin: reader.stdin, nextTick: riftyProcess.nextTick };
  installInputStream(proc, Duplex);
  const input = proc.stdin as unknown as import('node:stream').Duplex;
  const notify = async (eof: boolean) => {
    const ready = new Promise<void>((resolve) =>
      port1.addEventListener(
        'message',
        () => {
          input.pause();
          proc.nextTick(() => resolve());
        },
        { once: true },
      ),
    );
    if (pull) {
      pipe.write(abc, () => {});
      if (eof) pipe.end();
    } else {
      port2.postMessage(abc);
      if (eof) port2.postMessage({ kind: 'stdin:eof' });
    }
    await ready;
  };
  return {
    pipe,
    input,
    notify,
    fd: Reflect.get(input, STDIN_FD) as StdinFdSource,
    send(bytes: Uint8Array) {
      if (pull)
        pipe.write(bytes, (err) => {
          if (err) throw err;
        });
      else port2.postMessage(bytes);
    },
    end() {
      if (pull) pipe.end();
      else port2.postMessage({ kind: 'stdin:eof' });
    },
    close() {
      port1.close();
      port2.close();
      pipe.close();
    },
  };
}

describe('stopping stdin between readiness and the delivery turn', () => {
  it('leaves the kernel bytes available to a synchronous inheritor', async () => {
    const { input, pipe, notify, close } = fixture(true);
    try {
      await new Promise<void>((resolve) => input.once('resume', () => resolve()).resume());
      await turn();
      await notify(false);
      const release = pipe.lend(() => {});
      try {
        expect(pipe.read(3, false)).toEqual(abc);
      } finally {
        release();
      }
    } finally {
      close();
    }
  });

  it('gives a parent both writes made before its first read at once, as Node', async () => {
    const { input, pipe, close } = fixture(true);
    try {
      const first = new Promise<string>((resolve) => input.once('data', (b) => resolve(text(b))));
      pipe.write(new Uint8Array([80]), () => {});
      pipe.write(abc, () => {});
      expect(await first).toBe('Pabc');
      input.pause();
      await turn();
    } finally {
      close();
    }
  });

  it("hands a paused parent's next bytes to a reading child without copying them to the parent", async () => {
    const { input, pipe, close } = fixture(true);
    try {
      // Written before that read, they would be the parent's too (the row above).
      const paused = Promise.withResolvers<void>();
      const child = new Promise<string>((resolve) => {
        input.on('data', () => {
          input.pause();
          paused.resolve();
          riftyProcess.nextTick(() => resolve(childRead(input)));
        });
      });
      pipe.write(new Uint8Array([80]), () => {});
      await paused.promise;
      pipe.write(abc, () => {});
      expect(await child).toBe('abc');
      await turn();
      expect(input.readableLength).toBe(0);
    } finally {
      close();
    }
  });

  it.each([
    [true, false],
    [true, true],
    [false, false],
    [false, true],
  ])('leaves the async reader live (pull %s, EOF %s)', async (pull, eof) => {
    const { input, notify, close } = fixture(pull);
    const first = childRead(input);
    try {
      await new Promise<void>((resolve) => input.once('resume', () => resolve()).resume());
      await turn();
      await notify(eof);
      await turn();
      expect(await first).toBe('abc');
      if (eof) expect(await childRead(input)).toBe('end');
    } finally {
      close();
    }
  });
});

describe.each([true, false])('installed stdin (kernel pull %s)', (pull) => {
  it.each(['large', 'separate'])('one read per readable event drains %s writes', async (mode) => {
    const { input, pipe, send, end, close } = fixture(pull);
    const chunks: Buffer[] = [];
    const data = Buffer.alloc(65539, 97);
    data.write('xyz', 65536);
    try {
      const done = new Promise<void>((resolve) => input.once('end', resolve));
      input.on('readable', () => {
        const b = input.read();
        if (b) chunks.push(b);
      });
      if (mode === 'large') {
        if (pull)
          pipe.write(data, (err) => {
            if (!err) end();
          });
        else {
          send(data.subarray(0, 65536));
          send(data.subarray(65536));
          end();
        }
      } else {
        for (const b of [
          data.subarray(0, 30000),
          data.subarray(30000, 60000),
          data.subarray(60000),
        ]) {
          const next = new Promise<void>((resolve) => input.once('readable', resolve));
          send(b);
          await next;
        }
        end();
      }
      await done;
      expect(Buffer.concat(chunks)).toEqual(data);
    } finally {
      input.destroy();
      close();
    }
  });

  it.each(['read', 'cancel'])('emits end then close on empty EOF after %s', async (op) => {
    const { input, end, close } = fixture(pull);
    const events: string[] = [];
    try {
      input.on('end', () => events.push('end'));
      const closed = new Promise<void>((resolve) =>
        input.once('close', () => {
          events.push('close');
          resolve();
        }),
      );
      end();
      expect(input.read(2)).toBeNull();
      if (op === 'cancel') {
        input.pause();
        await turn();
        expect(events).toEqual([]);
        expect(input.read(2)).toBeNull();
      }
      await closed;
      expect(events).toEqual(['end', 'close']);
    } finally {
      input.destroy();
      close();
    }
  });

  it('keeps buffered bytes readable before emitting end', async () => {
    const { input, send, end, close } = fixture(pull);
    try {
      const ended = new Promise<void>((resolve) => input.once('end', resolve));
      const ready = new Promise<void>((resolve) =>
        input.on('readable', () => {
          if (input.readableLength) resolve();
        }),
      );
      input.pause();
      send(abc);
      end();
      await ready;
      await turn();
      await turn();
      expect(input.readableEnded).toBe(false);
      expect(String(input.read())).toBe('abc');
      await ended;
    } finally {
      input.destroy();
      close();
    }
  });
});

it.each([
  'read',
  'read2',
  'readable',
  'once',
  'prepend',
  'iterate',
  'resume',
  'resume-eof',
  'double-readable',
  'double-iterate',
])('preserves demand after pausing inside data then %s', async (op) => {
  const { input, send, end, close } = fixture(true);
  const events: string[] = [];
  try {
    const done = new Promise<void>((resolve) => input.once('end', resolve));
    const paused = new Promise<void>((resolve) => {
      input.once('data', (b) => {
        events.push(String(b));
        input.pause();
        if (op.startsWith('double-')) {
          input.resume();
          input.pause();
        }
        const readable = () => {
          const chunk = input.read();
          if (chunk) events.push(String(chunk));
        };
        if (op === 'readable' || op === 'double-readable') input.on('readable', readable);
        if (op === 'once') input.once('readable', readable);
        if (op === 'prepend') input.prependListener('readable', readable);
        if (op === 'iterate' || op === 'double-iterate')
          void (async () => {
            for await (const b of input) events.push(String(b));
          })();
        if (op.startsWith('resume')) {
          input.on('data', (b) => {
            events.push(String(b));
          });
          input.resume();
        }
        riftyProcess.nextTick(() => {
          if (op === 'read' || op === 'read2')
            expect(input.read(op === 'read' ? undefined : 2)).toBeNull();
          resolve();
        });
      });
    });
    send(new Uint8Array([80]));
    await paused;
    if (op !== 'resume-eof') send(abc);
    end();
    if (op === 'read' || op === 'read2') {
      await turn();
      expect(input.readableLength).toBe(3);
      events.push(String(input.read()));
    }
    await done;
    expect(events).toEqual(op === 'resume-eof' ? ['P'] : ['P', 'abc']);
  } finally {
    input.destroy();
    close();
  }
});

it.each([3, 65536])('resumes after a pause from %i buffered bytes', async (length) => {
  const { input, send, end, close } = fixture(true);
  try {
    const ready = new Promise<void>((resolve) => input.once('readable', resolve));
    send(new Uint8Array(length));
    await ready;
    await turn();
    const stopped = new Promise<void>((resolve) =>
      input.once('data', (b) => {
        input.pause();
        expect(b.length).toBe(length);
        resolve();
      }),
    );
    input.resume();
    await stopped;
    await turn();
    const tail = new Promise<string>((resolve) => input.once('data', (b) => resolve(String(b))));
    input.resume();
    send(abc);
    end();
    expect(await tail).toBe('abc');
  } finally {
    input.destroy();
    close();
  }
});

it.each([true, false])(
  'closing fd 0 cancels the armed read without emitting EOF (pull %s)',
  async (pull) => {
    const { input, fd, send, end, close } = fixture(pull);
    const events: string[] = [];
    const baseline = activeRefs();
    try {
      for (const ev of ['data', 'end', 'close']) input.on(ev, () => events.push(ev));
      // Queue data and EOF on the push path before the first transport turn.
      if (!pull) {
        input.pause();
        await turn();
        send(abc);
        end();
        await turn();
        input.resume();
      } else {
        send(abc);
        end();
      }
      await new Promise<void>((resolve) => riftyProcess.nextTick(resolve));
      fd.close();
      const refs = activeRefs();
      await turn();
      expect({ events, refs }).toEqual({ events: [], refs: baseline });
      const closed = new Promise<void>((resolve) => input.once('close', resolve));
      input.destroy();
      await closed;
      expect(events).toEqual(['close']);
    } finally {
      input.destroy();
      close();
    }
  },
);

it('delivers one chunk or EOF per kernel read turn', async () => {
  const { input, send, end, close } = fixture(true);
  const events: string[] = [];
  try {
    send(abc);
    end();
    input.on('end', () => events.push('end'));
    const first = new Promise<void>((resolve) =>
      input.on('data', (b) => {
        events.push(String(b));
        resolve();
      }),
    );
    await first;
    expect(events).toEqual(['abc']);
    await turn();
    expect(events).toEqual(['abc', 'end']);
  } finally {
    input.destroy();
    close();
  }
});

it("serves pending descriptor reads and an inheriting child's read on empty EOF", async () => {
  const { input, fd, end, close } = fixture(true);
  try {
    const bytes = new Promise<Uint8Array | undefined>((resolve, reject) =>
      fd.read(3, (err, b) => (err ? reject(err) : resolve(b))),
    );
    const child = childRead(input, 3);
    end();
    expect(await bytes).toEqual(new Uint8Array());
    expect(await child).toBe('end');
  } finally {
    input.destroy();
    close();
  }
});

it.each([true, false])(
  'passes known EOF to a child before closing fd 0 (pull %s)',
  async (pull) => {
    const { input, end, fd, close } = fixture(pull);
    const child = fixture(true);
    try {
      end();
      if (!pull)
        await new Promise<void>((resolve, reject) =>
          fd.read(1, (error, b) => {
            if (error) reject(error);
            else if (b?.length !== 0) reject(Error('expected EOF'));
            else resolve();
          }),
        );
      expect(fd.readSync(1)).toHaveLength(0);
      let ended = false;
      child.input
        .on('end', () => {
          ended = true;
        })
        .resume();
      // The child's kernel input reads this fd on its demand: the known EOF, then the close.
      const detach = child.pipe.attach(inheritedStdin(input)!, (error) => {
        throw error;
      });
      for (let wait = 0; wait < 20 && !ended; wait++) await new Promise((r) => setTimeout(r, 5));
      expect(ended).toBe(true);
      fd.close();
      await turn();
      detach();
    } finally {
      input.destroy();
      child.input.destroy();
      child.close();
      close();
    }
  },
);

/** `sh -c <script>` (a host program) inheriting `input` as fd 0, as spawnUnder starts it; once its `cat` reads. */
async function hostProgramOn(input: unknown, script: string) {
  installChildCommandExecutor(createShellChildCommands());
  const hook = inheritedStdin(input)!;
  const signals: AbortSignal[] = [];
  let reading!: () => void;
  const read = new Promise<void>((resolve) => {
    reading = resolve;
  });
  const sh = withChildParent(
    1,
    () => spawn('sh', ['-c', script], { cwd: '/', stdio: ['inherit', 'pipe', 'pipe'] }),
    undefined,
    {
      read: (signal = new AbortController().signal, length = 100) => {
        signals.push(signal);
        reading();
        return hook.read(signal, length);
      },
    },
  );
  let out = '';
  sh.stdout!.on('data', (c) => {
    out += c;
  });
  sh.stderr!.on('data', (c) => {
    out += `[err]${c}`;
  });
  const exit = new Promise<unknown[]>((resolve) => sh.once('exit', (...args) => resolve(args)));
  await read;
  return { sh, exit, signals, out: () => out };
}

describe('a host program on an inherited fd 0', () => {
  // rifty's `cat` runs in sh's process, which ends its whole tree when killed (compat process.md):
  // its read leaves with it. Node, the same shape (`sh -c 'echo go; exec cat'` killed under a PTY):
  // the parent's readSync(0) takes `abc\n`. main: the kill ended sh's input.
  it('killed with its read in flight, leaves the next bytes to the parent', async () => {
    const { input, fd, send, close } = fixture(true);
    try {
      const { sh, exit, signals } = await hostProgramOn(input, 'echo go; cat');
      sh.kill();
      await exit;
      expect(signals.map((signal) => signal.aborted)).toEqual([true]); // withdrawn, not left queued
      const next = new Promise<Uint8Array | undefined>((resolve, reject) =>
        fd.read(100, (error, b) => (error ? reject(error) : resolve(b))),
      );
      send(abc);
      expect(text((await next) ?? null)).toBe('abc');
    } finally {
      installChildCommandExecutor(null);
      input.destroy();
      close();
    }
  });

  it('leaves what a nested sh did not read to the next command, without a Worker too', async () => {
    const { input, send, end, close } = fixture(true);
    try {
      const { exit, out } = await hostProgramOn(input, "sh -c 'read a; echo 1$a'; sh -c :; cat");
      send(new TextEncoder().encode('a\nb\n'));
      end();
      expect(await exit).toEqual([0, null]);
      expect(out()).toBe('1a\nb\n');
    } finally {
      installChildCommandExecutor(null);
      input.destroy();
      close();
    }
  });

  // Declared (ADR-0619): the parent closing its fd 0 ends an inheriting child's input, as a node child's.
  it("ends the program's input when the parent closes its fd 0", async () => {
    const { input, fd, close } = fixture(true);
    try {
      const { exit, out } = await hostProgramOn(input, 'echo go; cat; echo done');
      fd.close();
      expect(await exit).toEqual([0, null]);
      expect(out()).toBe('go\ndone\n');
    } finally {
      installChildCommandExecutor(null);
      input.destroy();
      close();
    }
  });
});
