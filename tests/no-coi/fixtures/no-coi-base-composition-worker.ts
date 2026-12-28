/// <reference lib="webworker" />
/**
 * A no-COI toolchain whose owner composition lists no optional part (ADR-0622): no npm installer,
 * no project command, no OPFS storage, twin preparation's absence; and so no shell (nor its git): the
 * stock program and child with the shell's absence, the child with twin preparation's absence
 * (`no-coi-base-composition-program.ts`, `-child.ts`). `?command` in the Worker URL composes the
 * shell, its git and the project command, still without the installer; `?alone` leaves child processes
 * and threads out too.
 */
import type { NoCoiCapability } from '@riftydev/workbench/internal/no-coi/owner';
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
  child: async () =>
    (await import('./no-coi-base-composition-child.ts')).startBaseCompositionChild(),
  owner: async () => {
    const { startNoCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
    const { searchParams } = new URL(self.location.href);
    const command = searchParams.has('command');
    const capabilities: NoCoiCapability[] = [
      ...(searchParams.has('alone') ? [] : (['child-process', 'worker-threads'] as const)),
      'readline',
      'web-streams',
      'vm',
      'wasi',
      'zlib',
      'net',
      'fetch',
      ...(command ? (['shell', 'git'] as const) : []),
    ];
    startNoCoiOwner({
      capabilities,
      program: () => import('./no-coi-base-composition-program.ts'),
      childEntry: () => import('./no-coi-base-composition-child.ts'),
      install: undefined,
      projectCommand: command
        ? () => import('@riftydev/workbench/internal/no-coi/project-command')
        : undefined,
      twins: Object.assign(
        () => import('@riftydev/workbench/internal/no-coi/native-twins-absent'),
        {
          absent: true,
        } as const,
      ),
      opfs: undefined,
    });
  },
});
