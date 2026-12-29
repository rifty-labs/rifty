import type { NoCoiChildComposition } from '@riftydev/runtime-js/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoCoiOwnerComposition } from './no-coi-owner-composition.ts';
import type { startNoCoiOwner } from './no-coi-owner-core.ts';
import { type NoCoiChildModule, startNoCoiWorker } from './no-coi-worker.ts';

afterEach(() => vi.unstubAllGlobals());

/** A loader of a child module whose starter tells `seen` it started that module's composition. */
function childModule(seen: string[], fails: boolean): () => Promise<NoCoiChildModule> {
  const module: NoCoiChildModule = {
    composition: {} as NoCoiChildComposition,
    installNoCoiChildWorker: (composition) => {
      seen.push(composition === module.composition ? 'started' : 'started another');
    },
  };
  return () => (fails ? Promise.reject(new Error('child')) : Promise.resolve(module));
}

/** What happens, in which microtask counted from the call: `run` given a child realm's dispatch. */
async function turns(run: (seen: string[]) => void): Promise<string[]> {
  const seen: string[] = [];
  vi.stubGlobal('self', { name: 'rifty-no-coi-node-child/v1' });
  vi.stubGlobal('reportError', (error: Error) => seen.push(`reported ${error.message}`));
  run(seen);
  let turn = 0;
  const tick = () => {
    seen.push(`${++turn}`);
    if (turn < 6) queueMicrotask(tick);
  };
  queueMicrotask(tick);
  await new Promise((resolve) => setTimeout(resolve));
  return seen;
}

describe('startNoCoiWorker', () => {
  // The dispatch adds no turn of its own to a stage: not before it runs, not to its failure.
  it('runs the owner stage at once, hands it the child stage, reports its failure in the next microtask', async () => {
    const seen: string[] = [];
    vi.stubGlobal('self', { name: '' });
    vi.stubGlobal('reportError', (error: Error) => seen.push(`reported ${error.message}`));
    const child = childModule(seen, false);
    startNoCoiWorker({
      child,
      owner: (handed) => {
        seen.push(handed === child ? 'owner, handed the child stage' : 'owner, handed another');
        return Promise.reject(new Error('owner'));
      },
    });
    queueMicrotask(() => seen.push('next microtask'));
    await new Promise((resolve) => setTimeout(resolve));
    expect(seen).toEqual(['owner, handed the child stage', 'reported owner', 'next microtask']);
  });

  // Before, the child stage awaited its module and called the starter: the same turns.
  it.each([
    ['starts the loaded module', false],
    ['reports a failed load', true],
  ])('%s in the turn an `await` of it did', async (_, fails) => {
    const awaited = await turns((seen) => {
      const load = childModule(seen, fails);
      (async () => {
        const module = await load();
        module.installNoCoiChildWorker(module.composition);
      })().catch(reportError);
    });
    const dispatched = await turns((seen) => {
      startNoCoiWorker({ child: childModule(seen, fails), owner: () => Promise.resolve() });
    });
    expect(dispatched).toEqual(awaited);
    expect(dispatched).toContain(fails ? 'reported child' : 'started');
  });
});

// Type rows: the package's typecheck compiles them (no lane type-checks `tests/`); never called.
describe('the child module is stated once', () => {
  const never = () => Promise.reject(new Error('never loaded'));
  /** The stock child, its builtins changed: another module than the one the child stage starts. */
  const another = async () => ({
    ...(await import('./no-coi-child-entry.ts')),
    composition: { ...(await import('./no-coi-child-entry.ts')).composition, builtins: [] },
  });

  it('the owner has no field for one', () => {
    const composition = (): NoCoiOwnerComposition => ({
      capabilities: [],
      program: never,
      // @ts-expect-error: the owner takes the child stage's loader from the dispatch
      childEntry: another,
      install: undefined,
      projectCommand: undefined,
      twins: never,
      opfs: undefined,
    });
    expect(composition).toBeTypeOf('function');
  });

  it('the owner takes no loader but the child stage', () => {
    const stages = (start: typeof startNoCoiOwner, composition: NoCoiOwnerComposition) =>
      startNoCoiWorker({
        child: () => import('./no-coi-child-entry.ts'),
        owner: async () => {
          // @ts-expect-error: only the dispatch hands a child stage to the owner
          start(composition, another);
        },
      });
    expect(stages).toBeTypeOf('function');
  });
});
