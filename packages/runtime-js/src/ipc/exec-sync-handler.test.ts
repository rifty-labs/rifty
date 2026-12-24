import { setKernelWorkerUrl } from '@riftydev/kernel';
import { afterEach, expect, it } from 'vitest';
import { installKernelWorkers } from '../builtins/kernel-workers.ts';
import { configureNodeEntryWorker, resetNodeEntryWorkerUrl } from '../builtins/node-entry-url.ts';
import {
  closeKernelWorkerPeer,
  installKernelWorkerBoundary,
} from '../internal/kernel-worker-boundary.test-helper.ts';
import { syncChildHandler } from './exec-sync-handler.ts';
import type { SyncChildRequest } from './sync-child-frame.ts';

afterEach(resetNodeEntryWorkerUrl);

// What a child returns: parity `child_process/sync-forms`. Here the Worker itself dies.
it('a child whose Worker dies fails the call instead of leaving its caller blocked', async () => {
  const restore = installKernelWorkerBoundary(closeKernelWorkerPeer);
  try {
    installKernelWorkers();
    setKernelWorkerUrl('https://host.test/kernel-worker.js');
    configureNodeEntryWorker('https://host.test/node.js', {
      RIFTY_KERNEL_WORKER_URL: 'https://host.test/kernel-worker.js',
    });
    const request: SyncChildRequest = {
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
    await expect(syncChildHandler()(request, { callerPid: 1 })).rejects.toThrow(
      /peer.*closed unexpectedly/i,
    );
  } finally {
    restore();
  }
});
