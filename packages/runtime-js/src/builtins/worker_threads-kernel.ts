/**
 * A thread's realm as a kernel Worker. Needs SharedArrayBuffer; comes with the node-entry worker URL
 * (`kernel-workers.ts`).
 */

import { NotImplementedError } from '@riftydev/io';
import {
  type ProcessHandle,
  type SpawnWorkerSpec,
  globalProcessManager,
  observeProcessTerminalOutcome,
} from '@riftydev/kernel';
import {
  buildConfiguredNodeEntryWorkerEntry,
  getConfiguredNodeEntryWorkerUrl,
} from './node-entry-runtime-config.ts';
import { type StartThreadRealm, threadProcess } from './worker_threads-realm.ts';

export const startKernelRealm: StartThreadRealm = (launch, program, events) => {
  if (getConfiguredNodeEntryWorkerUrl() === null) {
    throw new NotImplementedError(
      'worker_threads.Worker.node-entry',
      'kernel-backed Worker requires setNodeEntryWorkerUrl(...)',
    );
  }
  const entry = buildConfiguredNodeEntryWorkerEntry(launch);
  const { pid, ppid, cwd } = threadProcess(program.process);
  const spec: SpawnWorkerSpec = {
    entry,
    argv: program.argv,
    env: program.env,
    cwd,
    // serve:true: the kernel never drain-reaps the worker; its node-entry
    // bootstrap drains it without a cap and exits the Node way (ADR-0446 §5).
    serve: true,
    ...(program.transfer.length === 0 ? {} : { transfer: program.transfer }),
  };
  const handle: ProcessHandle = globalProcessManager.spawnWorkerThread(
    spec,
    { pid, ppid },
    { cwd },
  );
  if (handle.kind === 'worker') {
    handle.on('message', (envelope) => events.message(envelope));
    handle.on('ipc:error', (wire) => events.error(wire));
  }
  observeProcessTerminalOutcome(handle, (outcome) => {
    if (outcome.kind === 'peererror') events.peerError(outcome.error);
    else events.exit(typeof outcome.code === 'number' ? outcome.code : 1);
  });
  return handle.kind !== 'worker'
    ? null
    : {
        stdout: handle.stdout(),
        stderr: handle.stderr(),
        send: (message, transfer) => handle.send(message, transfer),
        kill: () => void handle.kill('SIGKILL'),
      };
};
