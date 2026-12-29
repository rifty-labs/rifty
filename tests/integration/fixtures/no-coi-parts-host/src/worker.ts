/// <reference lib="webworker" />
/**
 * A host's Worker over every no-COI part one can compose today: `?shell` with the shell and its
 * project command, without it exec's own part. `child.ts` is the set's Node list, which the spec puts
 * beside this file.
 */
import type { NoCoiListedCapability } from '@riftydev/workbench/internal/no-coi/owner';
import { nativeTwinsAbsentOwner } from '@riftydev/workbench/internal/no-coi/native-twins-absent-owner';
import { startNoCoiWorker } from '@riftydev/workbench/internal/no-coi/worker';

declare const self: DedicatedWorkerGlobalScope;

const withShell = new URL(self.location.href).searchParams.has('shell');
const zlib = async () => (await import('@riftydev/runtime-js/internal/builtins/zlib')).zlibBuiltins;
const shell = async () =>
  withShell
    ? (await import('@riftydev/workbench/internal/no-coi/shell')).noCoiShell
    : undefined;

startNoCoiWorker({
  child: async () => {
    const module = await import('./child.ts');
    return { ...module, composition: module.composition(await zlib(), await shell()) };
  },
  owner: async () => {
    const { noCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
    const capabilities: NoCoiListedCapability[] = ['child-process', 'worker-threads', 'zlib'];
    return {
      start: noCoiOwner({
        capabilities,
        install: {
          installer: () => import('@riftydev/workbench/internal/no-coi/npm-install'),
          claims: () => import('@riftydev/workbench/internal/no-coi/npm-install-claims'),
        },
        projectCommand: withShell
          ? () => import('@riftydev/workbench/internal/no-coi/project-command')
          : undefined,
        twins: nativeTwinsAbsentOwner,
        opfs: undefined,
      }),
    };
  },
});
