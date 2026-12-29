/// <reference lib="webworker" />
/**
 * A host's Worker over every no-COI part one can compose today: `?shell` with the shell and its
 * project command, without it exec's own part. `program.ts` and `child.ts` are the set's fixtures,
 * which the spec puts beside this file. Not here: `native-twins`, whose child part has no home yet.
 */
import type { NoCoiCapability } from '@riftydev/workbench/internal/no-coi/owner';
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';

declare const self: DedicatedWorkerGlobalScope;

const withShell = new URL(self.location.href).searchParams.has('shell');
const zlib = async () => (await import('@riftydev/runtime-js/internal/builtins/zlib')).zlibBuiltins;
const shell = async () =>
  withShell
    ? (await import('@riftydev/workbench/internal/no-coi/shell')).installProjectShell
    : undefined;

startNoCoiWorker({
  child: async () =>
    (await import('./child.ts')).startFrontendBuildChild(await zlib(), await shell()),
  owner: async () => {
    const { startNoCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
    const capabilities: NoCoiCapability[] = [
      'child-process',
      'worker-threads',
      'zlib',
      'npm-install',
      ...(withShell ? (['shell', 'git'] as const) : []),
    ];
    startNoCoiOwner({
      capabilities,
      program: async () => {
        const module = await import('./program.ts');
        return { ...module, list: module.list(await zlib(), await shell()) };
      },
      childEntry: async () => ({
        composition: (await import('./child.ts')).composition(await zlib(), await shell()),
      }),
      install: {
        installer: () => import('@riftydev/workbench/internal/no-coi/npm-install'),
        claims: () => import('@riftydev/workbench/internal/no-coi/npm-install-claims'),
      },
      projectCommand: withShell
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
