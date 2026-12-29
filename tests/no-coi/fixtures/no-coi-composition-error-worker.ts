/// <reference lib="webworker" />
/**
 * Compositions that disagree with themselves (ADR-0622), one per `?case=`: the stock owner's parts and
 * the stock program and child, each case changing one thing. Before ready: a capability without what
 * it requires, an owner part against the list both ways. At landing: the program's or the child's
 * parts against the list. A case's child module is the child stage's, which the owner checks; no
 * child of these ever starts a program.
 */
import type { BuiltinGroup } from '@riftydev/io';
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import type {
  NoCoiCapability,
  NoCoiOwnerComposition,
} from '@riftydev/workbench/internal/no-coi/owner';
import {
  type NoCoiChildModule,
  startNoCoiWorker,
} from '@riftydev/workbench/internal/no-coi/worker';

declare const self: DedicatedWorkerGlobalScope;

const STOCK: readonly NoCoiCapability[] = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
  'fetch',
  'shell',
  'git',
  'npm-install',
  'native-twins',
  'opfs',
];
const without = (...left: NoCoiCapability[]) => STOCK.filter((id) => !left.includes(id));

const zlibAbsent = async () => (await import('@riftydev/io')).zlibAbsent;
/** The stock program, its zlib group replaced (`undefined`: left out of the list). */
const program = (zlib?: () => Promise<BuiltinGroup>) => async () => {
  const module = await import('../../../packages/workbench/src/workers/no-coi-owner-program.ts');
  if (zlib === undefined) return module;
  const absent = await zlib();
  const builtins = module.list.builtins.map((group) =>
    group.capability === 'zlib' ? absent : group,
  );
  return { ...module, list: { ...module.list, builtins } };
};
const stockChild = () => import('../../../packages/workbench/src/workers/no-coi-child-entry.ts');
/** The stock child, its builtins changed. */
const child =
  (change: (groups: readonly BuiltinGroup[]) => BuiltinGroup[]) =>
  async (): Promise<NoCoiChildModule> => {
    const module = await stockChild();
    return {
      ...module,
      composition: { ...module.composition, builtins: change(module.composition.builtins) },
    };
  };

type Case = Partial<NoCoiOwnerComposition> & { child?: () => Promise<NoCoiChildModule> };
const CASES: Record<string, Case> = {
  'net-needs-fetch': { capabilities: without('fetch') },
  'fetch-needs-web-streams': { capabilities: without('web-streams') },
  'git-needs-shell': { capabilities: without('shell') },
  'shell-includes-git': { capabilities: without('git') },
  'owner-part-missing': { opfs: undefined },
  'owner-part-unlisted': { capabilities: without('opfs') },
  'program-absence': { program: program(zlibAbsent) },
  'child-absence': {
    child: async () => import('./no-coi-without-zlib-child.ts'),
  },
  'child-neither': { child: child((groups) => groups.filter((g) => g.capability !== 'zlib')) },
  // A JS host's loader that forgot to return the module: loaded, so not taken for one that did not load.
  'child-not-returned': { child: (async () => void (await stockChild())) as never },
  'child-unlisted': { capabilities: without('zlib'), program: program(zlibAbsent) },
  'child-without-net': { child: () => import('./no-coi-without-net-child.ts') },
  'child-twins': {
    capabilities: without('native-twins'),
    twins: Object.assign(() => import('@riftydev/workbench/internal/no-coi/native-twins-absent'), {
      absent: true,
    } as const),
  },
};

const variant = CASES[new URL(self.location.href).searchParams.get('case') ?? ''];
const { child: childStage = stockChild, ...owner } = variant ?? {};
startNoCoiWorker({
  child: childStage,
  owner: async (handed) => {
    if (variant === undefined) throw new Error('no such case');
    const { startNoCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
    startNoCoiOwner(
      {
        capabilities: STOCK,
        program: program(),
        install: {
          installer: () => import('@riftydev/workbench/internal/no-coi/npm-install'),
          claims: () => import('@riftydev/workbench/internal/no-coi/npm-install-claims'),
        },
        projectCommand: () => import('@riftydev/workbench/internal/no-coi/project-command'),
        twins: () => import('@riftydev/workbench/internal/no-coi/native-twins'),
        opfs: opfsStorage,
        ...owner,
      },
      handed,
    );
  },
});
