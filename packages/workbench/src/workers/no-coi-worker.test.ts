import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoCoiOwnerComposition } from './no-coi-owner-composition.ts';
import { startNoCoiWorker } from './no-coi-worker.ts';

afterEach(() => vi.unstubAllGlobals());

describe('startNoCoiWorker', () => {
  // The dispatch adds no turn of its own to a stage: not before it runs, not to its failure.
  it.each([
    ['child', 'rifty-no-coi-node-child/v1'],
    ['owner', ''],
  ])(
    'runs the %s stage at once and reports its failure in the next microtask',
    async (stage, name) => {
      const seen: string[] = [];
      vi.stubGlobal('self', { name });
      vi.stubGlobal('reportError', (error: Error) => seen.push(`reported ${error.message}`));
      const fails = (which: string) => () => {
        seen.push(which);
        return Promise.reject(new Error(which));
      };
      startNoCoiWorker({ owner: fails('owner'), child: fails('child') });
      queueMicrotask(() => seen.push('next microtask'));
      await new Promise((resolve) => setTimeout(resolve));
      expect(seen).toEqual([stage, `reported ${stage}`, 'next microtask']);
    },
  );
});

// Type rows: the package's typecheck compiles them (no lane type-checks `tests/`); never called.
describe('the child module is stated once', () => {
  const never = () => Promise.reject(new Error('never loaded'));
  /** The stock child, its builtins changed: another module than the one the child stage starts. */
  const another = async () => ({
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
});
