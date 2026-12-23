/**
 * ADR-0631: every Worker's spec says whether its sync requests are relayed, stamped where its
 * ring is attached: `false` only in a realm marked a sync-request root, on every spawn path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKernelDispatcher } from '../src/ipc/kernel-dispatcher.ts';
import { SabRing } from '../src/ipc/sab-ring.ts';
import { decodeReply, encodeRequest } from '../src/ipc/sync-rpc.ts';
import { ProcessManager } from '../src/process-manager.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearSyncRequestRoot,
  clearWorkerFactoryForTests,
  markSyncRequestRoot,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
} from '../src/spawn-worker.ts';
import type { WorkerInitMessage, WorkerSpawnSpec } from '../src/worker-entry.ts';

const inits: WorkerInitMessage[] = [];

beforeEach(() => {
  setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  setWorkerFactoryForTests(
    (): WorkerLike => ({
      terminate: vi.fn(),
      postMessage: (message: unknown) => inits.push(message as WorkerInitMessage),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
});

afterEach(() => {
  inits.length = 0;
  clearSyncRequestRoot();
  clearWorkerFactoryForTests();
  clearKernelWorkerUrl();
  clearKernelDispatcher();
});

const spec = (name: string) => ({
  entry: { kind: 'source' as const, code: 'void 0;', sourceUrl: `/${name}.js` },
  argv: ['rifty', `/${name}.js`],
  env: {},
  cwd: '/workspace',
});

/** The `relayed` stamp of a program, a worker_thread and a `spawnSync` child spawned here. */
async function stamps(): Promise<Record<string, boolean>> {
  const manager = new ProcessManager();
  const program = manager.spawnWorker('node', { ...spec('program'), stdinMode: 'pull' });
  const programInit = inits.at(-1)?.spec as WorkerSpawnSpec;
  manager.spawnWorker('node', spec('thread'), program.pid, {
    threadIdentity: { pid: program.pid, ppid: 1 },
  });
  const threadInit = inits.at(-1)?.spec as WorkerSpawnSpec;
  // `spawnSync`: the program's own sync request asks this realm for an inherited child.
  getKernelDispatcher().register('test.spawnSync', async (_payload, caller) => {
    if (!caller) throw new Error('no caller');
    const child = await manager.spawnInheritedWorker(caller, 'node', async () => spec('sync'));
    return child.pid;
  });
  const ring = SabRing.attach(programInit.syncRing, programInit.payloadCapacity);
  ring.writeRequest(encodeRequest({ method: 'test.spawnSync', payload: null }));
  expect(decodeReply(await ring.waitReplyAsync(5_000))).toMatchObject({ ok: true });
  const syncInit = inits.at(-1)?.spec as WorkerSpawnSpec;
  expect(syncInit.argv[1]).toBe('/sync.js');
  return {
    program: programInit.relayed,
    thread: threadInit.relayed,
    spawnSync: syncInit.relayed,
  };
}

describe('WorkerSpawnSpec.relayed (ADR-0631)', () => {
  it('a sync-request root (the Workbench owner) stamps every child direct', async () => {
    markSyncRequestRoot();
    expect(await stamps()).toEqual({ program: false, thread: false, spawnSync: false });
  });

  it('an unmarked realm (a guest Node realm) stamps every child relayed', async () => {
    expect(await stamps()).toEqual({ program: true, thread: true, spawnSync: true });
  });

  it('a guest that sets the old global mark itself still stamps every child relayed', async () => {
    Reflect.set(globalThis, '__riftySyncRequestRoot__', true);
    try {
      expect(await stamps()).toEqual({ program: true, thread: true, spawnSync: true });
    } finally {
      Reflect.deleteProperty(globalThis, '__riftySyncRequestRoot__');
    }
  });
});
