/** ADR-0628: every Worker a realm spawns carries the VFS mirrors the realm adopted, set once. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  inheritVfsMirrors,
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

function spawnedMirrors(): readonly SharedArrayBuffer[] | undefined {
  spawnKernelWorker(
    { entry: { kind: 'url', url: '/entry.js' }, argv: ['rifty'], env: {}, cwd: '/' },
    { pid: posted.length + 2, ppid: 1 },
  );
  return posted.at(-1)?.spec.vfsMirrors;
}

it('spawns carry the first mirror list set in the realm, none before it', () => {
  expect(spawnedMirrors()).toBeUndefined();
  const mirrors = [new SharedArrayBuffer(64), new SharedArrayBuffer(64)];
  inheritVfsMirrors(mirrors);
  inheritVfsMirrors([new SharedArrayBuffer(64)]);
  inheritVfsMirrors([]);
  const [first, second] = mirrors;
  mirrors.pop();
  expect(spawnedMirrors()).toStrictEqual([first, second]);
  expect(spawnedMirrors()?.[1]).toBe(second);
});
