import type { BuiltinGroup } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import { forgetRefusals, refusalLeft } from '../../internal/thread-refusals.ts';
import { assertNoCoiThreads, endNoCoiThreads, startNoCoiThread } from '../../ipc/no-coi-thread.ts';
import { installThreadRealms } from '../thread-realms.ts';
import { workerThreadsBuiltins } from './worker-threads.ts';

/** `worker_threads` of a no-COI realm: its threads are Workers of the owner's. */
export const noCoiWorkerThreadsBuiltins: BuiltinGroup = {
  ...workerThreadsBuiltins,
  install() {
    workerThreadsBuiltins.install?.();
    installThreadRealms({ start: startNoCoiThread, assertAvailable: assertNoCoiThreads });
    groupHooks.endThreads = () => {
      endNoCoiThreads();
      forgetRefusals();
    };
    groupHooks.refusalLeft = refusalLeft;
  },
};
