import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoCoiOwnerComposition } from './no-coi-owner-composition.ts';
import type { noCoiOwner } from './no-coi-owner-core.ts';
import {
  type NoCoiChildModule,
  type NoCoiOwnerModule,
  type NoCoiWorkerStages,
  startNoCoiWorker,
} from './no-coi-worker.ts';

afterEach(() => vi.unstubAllGlobals());

/** Both stages, telling `seen` which one is asked and what the dispatch starts its module with. */
function stages(seen: string[], fails: boolean): NoCoiWorkerStages {
  const stage = <T>(which: string, module: T) => {
    seen.push(`asks ${which}`);
    return fails ? Promise.reject(new Error(which)) : Promise.resolve(module);
  };
  const childModule: NoCoiChildModule = {
    composition: {} as NoCoiChildModule['composition'],
    installNoCoiChildWorker: (composition) => {
      seen.push(composition === childModule.composition ? 'child started' : 'another composition');
    },
  };
  const ownerModule: NoCoiOwnerModule = {
    start: (handed) => {
      seen.push(handed === child ? 'owner started with the child stage' : 'another child');
    },
  };
  const child = () => stage('child', childModule);
  return { child, owner: () => stage('owner', ownerModule) };
}

describe('startNoCoiWorker', () => {
  // The dispatch adds no turn of its own: it starts a module, and reports a failure, in the microtask
  // an `await` of the module in the stage did. The other stage is not asked.
  it.each([
    ['child', false, ['asks child', 'child started', 'microtask 1', 'microtask 2']],
    ['child', true, ['asks child', 'microtask 1', 'reported child', 'microtask 2']],
    [
      'owner',
      false,
      ['asks owner', 'owner started with the child stage', 'microtask 1', 'microtask 2'],
    ],
    ['owner', true, ['asks owner', 'microtask 1', 'reported owner', 'microtask 2']],
  ])('%s realm, its module fails to load: %s', async (realm, fails, expected) => {
    const seen: string[] = [];
    vi.stubGlobal('self', { name: realm === 'child' ? 'rifty-no-coi-node-child/v1' : '' });
    vi.stubGlobal('reportError', (error: Error) => seen.push(`reported ${error.message}`));
    startNoCoiWorker(stages(seen, fails));
    queueMicrotask(() => {
      seen.push('microtask 1');
      queueMicrotask(() => seen.push('microtask 2'));
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(seen).toEqual(expected);
  });
});

// Type rows: the package's typecheck compiles them (no lane type-checks `tests/`); never called.
describe('the child module is stated once', () => {
  const child = () => import('./no-coi-child-entry.ts');
  /** The stock child, its builtins changed: another module than the one the child stage loads. */
  const another = async (): Promise<NoCoiChildModule> => {
    const module = await child();
    return { ...module, composition: { ...module.composition, builtins: [] } };
  };

  it('the owner has no field for one', () => {
    const composition = (): NoCoiOwnerComposition => ({
      capabilities: [],
      program: () => Promise.reject(new Error('never loaded')),
      // @ts-expect-error: the dispatch hands the owner the child stage
      childEntry: another,
      install: undefined,
      projectCommand: undefined,
      twins: () => Promise.reject(new Error('never loaded')),
      opfs: undefined,
    });
    expect(composition).toBeTypeOf('function');
  });

  it('the owner stage returns its module: it is handed no loader, and has no argument for one', () => {
    const worker = (owner: typeof noCoiOwner, composition: NoCoiOwnerComposition) => {
      startNoCoiWorker({
        child,
        // @ts-expect-error: a stage takes no argument
        owner: async (handed: typeof child) => ({ start: owner(composition), handed }),
      });
      // @ts-expect-error: the owner takes its composition alone
      startNoCoiWorker({ child, owner: async () => ({ start: owner(composition, another) }) });
      startNoCoiWorker({
        child,
        // @ts-expect-error: an owner started here, with a loader of its own, is no module
        owner: async () => owner(composition)(another),
      });
    };
    expect(worker).toBeTypeOf('function');
  });
});
