/**
 * ADR-0548: a realm notes when it last `terminate()`d a Worker it made; a creator that ends reads it
 * to outlive that Worker's termination notice. The Worker is the one stand-in (Node has no DOM Worker).
 */
import { realmRecord } from '@riftydev/io';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KERNEL_LAST_WORKER_END_KEY, lastWorkerEnd } from '../src/shared-globals.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
  spawnKernelWorker,
} from '../src/spawn-worker.ts';

class StubWorker implements WorkerLike {
  terminated = 0;
  postMessage(): void {}
  terminate(): void {
    this.terminated += 1;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

let workers: StubWorker[];

beforeEach(() => {
  workers = [];
  setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  setWorkerFactoryForTests(() => {
    const worker = new StubWorker();
    workers.push(worker);
    return worker;
  });
});

afterEach(() => {
  Reflect.deleteProperty(realmRecord, KERNEL_LAST_WORKER_END_KEY);
  clearWorkerFactoryForTests();
  clearKernelWorkerUrl();
  clearKernelDispatcher();
});

const spawn = (pid: number) =>
  spawnKernelWorker(
    {
      entry: { kind: 'source', code: 'void 0;', sourceUrl: '/t.js' },
      argv: ['rifty', '/t.js'],
      env: {},
      cwd: '/workspace',
    },
    { pid, ppid: 1 },
  );

it('a Worker started and alive leaves nothing noted', () => {
  spawn(100);
  expect(lastWorkerEnd()).toBeUndefined();
});

it('terminate() is noted as the moment the realm last ended a Worker', () => {
  const handle = spawn(100);
  const before = performance.now();
  handle.terminate();
  expect(workers.map((w) => w.terminated)).toEqual([1]);
  expect(lastWorkerEnd()).toBeGreaterThanOrEqual(before);
  expect(lastWorkerEnd()).toBeLessThanOrEqual(performance.now());
});

it('the later of two ends is the one noted', () => {
  const first = spawn(100);
  const second = spawn(101);
  first.terminate();
  const between = lastWorkerEnd() as number;
  const before = performance.now();
  second.terminate();
  expect(lastWorkerEnd()).toBeGreaterThanOrEqual(Math.max(between, before));
});

it("the moment is the machine's under a program's fake clock", () => {
  const handle = spawn(100);
  const before = performance.now();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(-1);
  try {
    handle.terminate();
  } finally {
    clock.mockRestore();
  }
  expect(lastWorkerEnd()).toBeGreaterThanOrEqual(before);
});
