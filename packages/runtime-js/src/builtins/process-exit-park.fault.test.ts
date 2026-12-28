/**
 * A kernel child's explicit `exit()`, and an error nobody takes, park in `awaitTermination`: nothing
 * queued runs after it, as in Node, whatever Workers it had (their host ends them, ADR-0647).
 */
import type { KernelProcessSpec } from '@riftydev/kernel';
import { afterEach, expect, it } from 'vitest';
import { resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { installNodeProcessShim } from '../ipc/install-process.ts';
import { dispatchUncaughtException, terminateFatal } from './process-lifecycle-events.ts';

const originalProcess = (globalThis as { process?: unknown }).process;

afterEach(() => {
  resetKeepalive();
  Object.defineProperty(globalThis, 'process', {
    value: originalProcess,
    writable: true,
    configurable: true,
  });
});

/** Stands in for `awaitTermination` (`never`): the Worker's terminate() is what really ends it. */
class Parked extends Error {}

function kernelChild(): {
  readonly process: ReturnType<typeof installNodeProcessShim>;
  readonly frames: unknown[];
  readonly parks: () => number;
  /** The report, the seal and the park, in order. */
  readonly ends: string[];
} {
  const ipc = new MessageChannel();
  const frames: unknown[] = [];
  ipc.port2.onmessage = (event) => frames.push(event.data);
  ipc.port2.start();
  let parks = 0;
  const ends: string[] = [];
  const spec: KernelProcessSpec = {
    pid: 2,
    ppid: 1,
    argv: ['node', '/entry.js'],
    env: {},
    cwd: '/workspace',
    stdio: {
      stdout: { write: () => {} },
      stderr: { write: () => ends.push('report') },
      stdin: new MessageChannel().port1,
      ipc: ipc.port1,
    },
    sealOutput: () => ends.push('seal'),
    awaitTermination: () => {
      parks += 1;
      ends.push('park');
      throw new Parked();
    },
  };
  return { process: installNodeProcessShim(spec), frames, parks: () => parks, ends };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

it("a kernel child's exit() requests its code, then parks", async () => {
  const { process, frames, parks } = kernelChild();

  expect(() => process.exit(3)).toThrow(Parked);
  await tick();

  expect(parks()).toBe(1);
  expect(frames).toEqual([{ kind: 'control:self-exit', code: 3 }]);
});

it('an error nobody takes prints its report, seals the output, then parks', async () => {
  const { process, frames, ends } = kernelChild();
  const seen: unknown[] = [];
  process.on('exit', (code: unknown) => {
    seen.push(code);
  });
  const error = new Error('failed');

  expect(dispatchUncaughtException(error, 'uncaughtException').kind).toBe('unhandled');
  expect(() => terminateFatal(error)).toThrow(Parked);
  await tick();

  expect(seen).toEqual([1]);
  expect(ends).toEqual(['report', 'seal', 'park']);
  expect(frames).toEqual([{ kind: 'control:self-exit', code: 1 }]);
});
