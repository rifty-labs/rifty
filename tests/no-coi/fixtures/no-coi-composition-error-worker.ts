/// <reference lib="webworker" />
/**
 * Compositions that disagree with themselves (ADR-0622), one per `?case=`: the stock owner's parts and
 * the stock Node list, each case changing one thing. Before ready: a capability without what it
 * requires, an id an owner part states written in the list. At landing: the Node list (the child
 * stage's module, which the owner checks) against the list. No child of these ever starts a program.
 */
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import type {
  NoCoiListedCapability,
  NoCoiOwnerComposition,
} from '@riftydev/workbench/internal/no-coi/owner';
import { nativeTwinsAbsentOwner } from '@riftydev/workbench/internal/no-coi/native-twins-absent-owner';
import {
  type NoCoiChildModule,
  startNoCoiWorker,
} from '@riftydev/workbench/internal/no-coi/worker';

declare const self: DedicatedWorkerGlobalScope;

const LISTED: readonly NoCoiListedCapability[] = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
  'fetch',
];
const without = (...left: NoCoiListedCapability[]) => LISTED.filter((id) => !left.includes(id));
/** As a JS host writes it: an id its owner part states. */
const plus = (id: string) => [...LISTED, id] as NoCoiListedCapability[];

const stockChild = () => import('../../../packages/workbench/src/workers/no-coi-child-entry.ts');
/** The stock Node list, its builtins changed. */
const child =
  (change: (groups: NoCoiChildModule['composition']['builtins']) => unknown[]) =>
  async (): Promise<NoCoiChildModule> => {
    const module = await stockChild();
    return {
      ...module,
      composition: {
        ...module.composition,
        builtins: change(module.composition.builtins) as never,
      },
    };
  };
const zlibAbsent = async () => (await import('@riftydev/io')).zlibAbsent;

type Case = Partial<NoCoiOwnerComposition> & { child?: () => Promise<NoCoiChildModule> };
const CASES: Record<string, Case> = {
  'net-needs-fetch': { capabilities: without('fetch') },
  'fetch-needs-web-streams': { capabilities: without('web-streams') },
  // No longer writable as a mismatch: `git` and `shell` are `projectCommand`'s.
  'git-needs-shell': { capabilities: plus('git'), projectCommand: undefined },
  'shell-includes-git': { capabilities: plus('shell') },
  // No longer writable as a mismatch: `opfs` is the part's.
  'owner-part-missing': { capabilities: plus('opfs'), opfs: undefined },
  'owner-part-unlisted': { capabilities: plus('opfs') },
  // The program module is gone: its case is the Node list's.
  'program-absence': {
    child: async () => {
      const absent = await zlibAbsent();
      return child((groups) => groups.map((g) => (g.capability === 'zlib' ? absent : g)))();
    },
  },
  'child-absence': { child: async () => import('./no-coi-without-zlib-child.ts') },
  'child-neither': { child: child((groups) => groups.filter((g) => g.capability !== 'zlib')) },
  // A JS host's loader that forgot to return the module.
  'child-not-returned': { child: (async () => void (await stockChild())) as never },
  'child-unlisted': { capabilities: without('zlib') },
  'child-without-net': { child: () => import('./no-coi-without-net-child.ts') },
  'child-twins': { twins: nativeTwinsAbsentOwner },
};

const variant = CASES[new URL(self.location.href).searchParams.get('case') ?? ''];
const { child: childStage = stockChild, ...owner } = variant ?? {};
startNoCoiWorker({
  child: childStage,
  owner: async () => {
    if (variant === undefined) throw new Error('no such case');
    const { noCoiOwner } = await import('@riftydev/workbench/internal/no-coi/owner');
    return {
      start: noCoiOwner({
        capabilities: LISTED,
        install: {
          installer: () => import('@riftydev/workbench/internal/no-coi/npm-install'),
          claims: () => import('@riftydev/workbench/internal/no-coi/npm-install-claims'),
        },
        projectCommand: () => import('@riftydev/workbench/internal/no-coi/project-command'),
        twins: () => import('@riftydev/workbench/internal/no-coi/native-twins'),
        opfs: opfsStorage,
        ...owner,
      }),
    };
  },
});
