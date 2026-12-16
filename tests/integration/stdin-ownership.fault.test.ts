import { describe, expect, it } from 'vitest';
import { Duplex } from '../../packages/io/src/index.ts';
import type { KernelStdioInputReader } from '../../packages/kernel/src/shared-globals.ts';
import { WorkerInput } from '../../packages/kernel/src/worker-stdin.ts';
import { stdinInheritHook } from '../../packages/runtime-js/src/builtins/process-stdin-inherit.ts';
import {
  installInputStream,
  makeStdinReader,
} from '../../packages/runtime-js/src/builtins/process-stdin-reader.ts';
import { riftyProcess } from '../../packages/runtime-js/src/builtins/process.ts';
import { queueIoCompletion } from '../../packages/runtime-js/src/builtins/timers.ts';

const turn = () => new Promise<void>((resolve) => queueIoCompletion(resolve));
const abc = new TextEncoder().encode('abc');

// Pause in the gap between a real ready notification and the pending I/O turn.
// WorkerInput.read returns a promise only on a blocking read. These are nonblocking.
function fixture(pull: boolean) {
  const { port1, port2 } = new MessageChannel();
  const pipe = new WorkerInput(() => port2.postMessage({ kind: 'stdin:ready' }));
  const reader = makeStdinReader(port1, false, pull ? (pipe as KernelStdioInputReader) : undefined);
  const proc = { stdin: reader.stdin, nextTick: riftyProcess.nextTick };
  installInputStream(proc, Duplex);
  const input = proc.stdin;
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

  it('hands a paused refill to the inheritor without copying the bytes to the parent', async () => {
    const { input, pipe, close } = fixture(true);
    const events: string[] = [];
    let received!: () => void;
    const consumed = new Promise<void>((resolve) => {
      received = resolve;
    });
    let detach: (() => void) | undefined;
    try {
      const paused = new Promise<void>((resolve) => {
        input.on('data', () => {
          input.pause();
          riftyProcess.nextTick(() => {
            detach = stdinInheritHook(input)!({
              data: (b) => {
                events.push(new TextDecoder().decode(b as Uint8Array));
                received();
              },
              end: () => events.push('end'),
            });
            resolve();
          });
        });
      });
      pipe.write(new Uint8Array([80]), () => {});
      await paused;
      pipe.write(abc, () => {});
      await consumed;
      await turn();
      expect(events).toEqual(['abc']);
      expect((input as unknown as Duplex).readableLength).toBe(0);
    } finally {
      detach?.();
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
    const events: string[] = [];
    const detach = stdinInheritHook(input)!({
      data: (b) => events.push(new TextDecoder().decode(b as Uint8Array)),
      end: () => events.push('end'),
    });
    try {
      await new Promise<void>((resolve) => input.once('resume', () => resolve()).resume());
      await turn();
      await notify(eof);
      await turn();
      expect(events).toEqual(eof ? ['abc', 'end'] : ['abc']);
    } finally {
      detach();
      close();
    }
  });
});
