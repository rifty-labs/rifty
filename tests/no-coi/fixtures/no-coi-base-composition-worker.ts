/// <reference lib="webworker" />
/**
 * A no-COI toolchain whose owner composition lists no optional part (ADR-0622): no npm installer,
 * no project command, no OPFS storage; and so no shell (nor its git): the stock Node list with the
 * shell's and twin preparation's absences (`no-coi-base-composition-child.ts`). `?command` in the Worker URL composes the
 * shell, its git and the project command, still without the installer; `?alone` leaves child processes
 * and threads out too.
 */
import type { NoCoiListedCapability } from '@riftydev/workbench/internal/no-coi/owner';
import { nativeTwinsAbsentOwner } from '@riftydev/workbench/internal/no-coi/native-twins-absent-owner';
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';

declare const self: DedicatedWorkerGlobalScope;

// A realm without OPFS storage never opens OPFS: each open is told to the page and refused.
const opened = new BroadcastChannel('no-coi-base-composition/opfs-opened');
StorageManager.prototype.getDirectory = () => {
  opened.postMessage(self.name);
  return Promise.reject(
    new DOMException('a realm without OPFS storage opened OPFS', 'SecurityError'),
  );
};

startNoCoiWorker({
  child: () => import('./no-coi-base-composition-child.ts'),
  owner: async () => {
    const { noCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
    const { searchParams } = new URL(self.location.href);
    const command = searchParams.has('command');
    const capabilities: NoCoiListedCapability[] = [
      ...(searchParams.has('alone') ? [] : (['child-process', 'worker-threads'] as const)),
      'readline',
      'web-streams',
      'vm',
      'wasi',
      'zlib',
      'net',
      'fetch',
    ];
    return {
      start: noCoiOwner({
        capabilities,
        install: undefined,
        projectCommand: command
          ? () => import('@riftydev/workbench/internal/no-coi/project-command')
          : undefined,
        twins: nativeTwinsAbsentOwner,
        opfs: undefined,
      }),
    };
  },
});
