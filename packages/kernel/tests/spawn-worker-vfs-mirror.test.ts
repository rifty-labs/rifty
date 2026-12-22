/** ADR-0628: every Worker a realm spawns carries the VFS mirror the realm adopted, set once. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  inheritVfsMirror,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
  spawnKernelWorker,
} from '../src/spawn-worker.ts';
import type { WorkerInitMessage } from '../src/worker-entry.ts';

const posted: WorkerInitMessage[] = [];

beforeEach(() => {
  setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  setWorkerFactoryForTests(
    (): WorkerLike => ({
      terminate: vi.fn(),
      postMessage: (message: unknown) => posted.push(message as WorkerInitMessage),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
});

afterEach(() => {
  clearWorkerFactoryForTests();
  clearKernelWorkerUrl();
  clearKernelDispatcher();
});

function spawnedMirror(): SharedArrayBuffer | undefined {
  spawnKernelWorker(
    { entry: { kind: 'url', url: '/entry.js' }, argv: ['rifty'], env: {}, cwd: '/' },
    { pid: posted.length + 2, ppid: 1 },
  );
  return posted.at(-1)?.spec.vfsMirror;
}

it('spawns carry the first mirror set in the realm, none before it', () => {
  expect(spawnedMirror()).toBeUndefined();
  const mirror = new SharedArrayBuffer(64);
  inheritVfsMirror(mirror);
  inheritVfsMirror(new SharedArrayBuffer(64));
  inheritVfsMirror(null);
  expect(spawnedMirror()).toBe(mirror);
  expect(spawnedMirror()).toBe(mirror);
});
