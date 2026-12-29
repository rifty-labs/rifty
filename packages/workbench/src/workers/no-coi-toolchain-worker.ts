/// <reference lib="webworker" />
/**
 * The stock no-COI Worker entry: the dispatch over stock's two stages (ADR-0622), built as one file
 * (`tools/publishing/inline-worker-entry.mjs`). The child's `import()` first, as before the dispatch
 * moved out: a bundler meets the two graphs in that order.
 */
import { startNoCoiWorker } from './no-coi-worker.ts';

startNoCoiWorker({
  child: async () => (await import('./no-coi-child-entry.ts')).startNoCoiChild(),
  owner: async () => {
    await import('./no-coi-toolchain-owner.ts');
  },
});
