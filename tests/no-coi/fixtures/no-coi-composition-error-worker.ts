/// <reference lib="webworker" />
/**
 * Compositions that disagree with themselves (ADR-0622), one per `?case=`: the stock owner's parts and
 * the stock program and child, each case changing one thing. Before ready: a capability without what
 * it requires, an owner part against the list both ways. At landing: the program's or the child's
 * parts against the list. No child of these ever starts a program: a child realm is the stock one.
 */
import type { BuiltinGroup } from '../../../packages/io/src/index.ts';
import type { NoCoiChildComposition } from '../../../packages/runtime-js/src/internal/index.ts';
import { opfsStorage } from '../../../packages/vfs/src/opfs-storage.ts';
import type {
  NoCoiCapability,
  NoCoiOwnerComposition,
} from '../../../packages/workbench/src/workers/no-coi-owner-composition.ts';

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

const zlibAbsent = async () => (await import('../../../packages/io/src/index.ts')).zlibAbsent;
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
  async (): Promise<{ composition: NoCoiChildComposition }> => {
    const { composition } = await stockChild();
    return { composition: { ...composition, builtins: change(composition.builtins) } };
  };

const CASES: Record<string, Partial<NoCoiOwnerComposition>> = {
  'net-needs-fetch': { capabilities: without('fetch') },
  'fetch-needs-web-streams': { capabilities: without('web-streams') },
  'git-needs-shell': { capabilities: without('shell') },
  'shell-includes-git': { capabilities: without('git') },
  'owner-part-missing': { opfs: undefined },
  'owner-part-unlisted': { capabilities: without('opfs') },
  'program-absence': { program: program(zlibAbsent) },
  'child-absence': {
    childEntry: async () => import('./no-coi-without-zlib-child.ts'),
  },
  'child-neither': { childEntry: child((groups) => groups.filter((g) => g.capability !== 'zlib')) },
  // A JS host's child module that forgot its export: loaded, so not taken for one that did not load.
  'child-no-composition': {
    childEntry: async () => ({}) as { composition: NoCoiChildComposition },
  },
  'child-unlisted': { capabilities: without('zlib'), program: program(zlibAbsent) },
  'child-without-net': { childEntry: () => import('./no-coi-without-net-child.ts') },
  'child-twins': {
    capabilities: without('native-twins'),
    twins: Object.assign(() => import('./no-coi-twins-absent.ts'), { absent: true } as const),
  },
};

if (self.name === 'rifty-no-coi-node-child/v1') (await stockChild()).startNoCoiChild();
else {
  const variant = CASES[new URL(self.location.href).searchParams.get('case') ?? ''];
  if (variant === undefined) throw new Error('no such case');
  // As the stock entry: the runtime Worker picks its storage by this mark when it starts.
  Object.defineProperty(globalThis, Symbol.for('rifty.runtime-js.sandbox-toolchain.v1'), {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });
  const { startNoCoiOwner } = await import(
    '../../../packages/workbench/src/workers/no-coi-owner-core.ts'
  );
  startNoCoiOwner({
    capabilities: STOCK,
    program: program(),
    childEntry: stockChild,
    install: {
      installer: () =>
        import('../../../packages/workbench/src/workers/no-coi-toolchain-install.ts'),
      claims: () => import('../../../packages/workbench/src/workers/no-coi-install-claims.ts'),
    },
    projectCommand: () =>
      import('../../../packages/workbench/src/workers/no-coi-project-command.ts'),
    twins: () => import('../../../packages/workbench/src/workers/no-coi-twin-preparation.ts'),
    opfs: opfsStorage,
    ...variant,
  });
}
