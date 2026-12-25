import { setKernelWorkerUrl } from '@riftydev/kernel';
import { afterEach, expect, it } from 'vitest';
import { configureNodeEntryWorker, resetNodeEntryWorkerUrl } from '../builtins/node-entry-url.ts';
import {
  closeKernelWorkerPeer,
  installKernelWorkerBoundary,
} from '../internal/kernel-worker-boundary.test-helper.ts';
import { syncChildHandler } from './exec-sync-handler.ts';
import { type SyncChildRequest, decodeSyncChildFrame } from './sync-child-frame.ts';

afterEach(resetNodeEntryWorkerUrl);

const NODE: SyncChildRequest = {
  file: 'node',
  args: ['/child.js'],
  cwd: '/',
  env: { PATH: '/usr/bin' },
  stdin: 'ignore',
  inputParts: 0,
  output: ['pipe', 'pipe'],
  timeout: 0,
  maxBuffer: 0,
  killSignal: 'SIGTERM',
};

// What a child returns: parity `child_process/sync-forms`. Here the Worker itself dies.
it('a child whose Worker dies fails the call instead of leaving its caller blocked', async () => {
  const restore = installKernelWorkerBoundary(closeKernelWorkerPeer);
  try {
    setKernelWorkerUrl('https://host.test/kernel-worker.js');
    configureNodeEntryWorker('https://host.test/node.js', {
      RIFTY_KERNEL_WORKER_URL: 'https://host.test/kernel-worker.js',
    });
    await expect(syncChildHandler()(NODE, { callerPid: 1 })).rejects.toThrow(
      /peer.*closed unexpectedly/i,
    );
  } finally {
    restore();
  }
});

// A caller dead of a signal ends once it is told the child's end: the output has to be through it.
it("the child's end comes after its last output, alone", async () => {
  const caller = { callerPid: 1 };
  const ask = syncChildHandler();
  const frame = async (payload: SyncChildRequest | null) =>
    decodeSyncChildFrame((await ask(payload, caller)) as Uint8Array);
  const first = await frame({ ...NODE, file: 'ps', args: [] });
  expect(first.chunks.length).toBeGreaterThan(0);
  expect(first.end).toBeUndefined();
  expect(await frame(null)).toEqual({ chunks: [], end: expect.objectContaining({ status: 0 }) });
});
