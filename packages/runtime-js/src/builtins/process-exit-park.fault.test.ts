/**
 * A kernel child's explicit `exit()` parks in `awaitTermination`: nothing queued runs after it, as
 * in Node, whatever Workers it had (their host ends them, ADR-0647).
 */
import type { KernelProcessSpec } from '@riftydev/kernel';
import { afterEach, expect, it } from 'vitest';
import { resetKeepalive } from '../internal/event-loop-keepalive.ts';
import { installNodeProcessShim } from '../ipc/install-process.ts';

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
} {
  const ipc = new MessageChannel();
  const frames: unknown[] = [];
  ipc.port2.onmessage = (event) => frames.push(event.data);
  ipc.port2.start();
  let parks = 0;
  const spec: KernelProcessSpec = {
    pid: 2,
    ppid: 1,
    argv: ['node', '/entry.js'],
    env: {},
    cwd: '/workspace',
    stdio: {
      stdout: { write: () => {} },
      stderr: { write: () => {} },
      stdin: new MessageChannel().port1,
      ipc: ipc.port1,
    },
    awaitTermination: () => {
      parks += 1;
      throw new Parked();
    },
  };
  return { process: installNodeProcessShim(spec), frames, parks: () => parks };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

it("a kernel child's exit() requests its code, then parks", async () => {
  const { process, frames, parks } = kernelChild();

  expect(() => process.exit(3)).toThrow(Parked);
  await tick();

  expect(parks()).toBe(1);
  expect(frames).toEqual([{ kind: 'control:self-exit', code: 3 }]);
});
