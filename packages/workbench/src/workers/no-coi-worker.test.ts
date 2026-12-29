import { afterEach, describe, expect, it, vi } from 'vitest';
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
