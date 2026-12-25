/**
 * ADR-0548: a realm committed to its own end (a Workbench owner's shutdown) does not `terminate()` the
 * Workers it made: a termination notice still queued as it ends is dropped and keeps its thread. Its
 * own end ends them. The Worker is the one stand-in (Node has no DOM Worker).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { KERNEL_REALM_ENDING_KEY, markRealmEnding } from '../src/shared-globals.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  getKernelDispatcher,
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
  Reflect.deleteProperty(globalThis, KERNEL_REALM_ENDING_KEY);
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

it('a live realm terminates the Worker it ends', () => {
  spawn(100).terminate();
  expect(workers.map((w) => w.terminated)).toEqual([1]);
});

it('an ending realm releases it: ring unserved, no terminate()', () => {
  const live = spawn(100);
  const released = spawn(101);
  markRealmEnding();
  released.terminate();
  live.terminate();
  expect(workers.map((w) => w.terminated)).toEqual([0, 0]);
  expect(getKernelDispatcher().getAttachmentCount()).toBe(0);
});
