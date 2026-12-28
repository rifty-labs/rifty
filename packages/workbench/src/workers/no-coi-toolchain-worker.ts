/// <reference lib="webworker" />
/** The stock no-COI Worker entry: the dispatch over stock's two stages (ADR-0622). */
import { startNoCoiWorker } from './no-coi-worker.ts';

startNoCoiWorker({
  owner: () => import('./no-coi-toolchain-owner.ts'),
  child: () => import('./no-coi-child-entry.ts'),
});
