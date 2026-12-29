import type { BuiltinGroup } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import workerThreads, { Worker, createWorkerThreadsModule } from '../worker_threads.ts';

export const workerThreadsBuiltins: BuiltinGroup = {
  capability: 'worker-threads',
  builtins: { worker_threads: () => workerThreads },
  install() {
    groupHooks.workerThreads = { module: workerThreads, Worker, create: createWorkerThreadsModule };
  },
};
