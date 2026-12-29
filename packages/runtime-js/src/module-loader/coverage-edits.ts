import type { EsmEdit } from './esm-edits.ts';

/**
 * The counters of a program that measures its coverage: set by the first
 * `Profiler.startPreciseCoverage` (`v8-coverage/profiler.ts`), empty otherwise. Asked where a body is
 * rendered, after what is kept for another run (ADR-0631, ADR-0636) was: no plan holds a counter.
 */
export const coverage: {
  edits:
    | ((source: string, file: string, module: boolean, head?: number) => readonly EsmEdit[])
    | undefined;
  /** `NODE_V8_COVERAGE`'s: the file of what ran since the last one; after `stop` there is none. */
  process: { readonly of: object; write(): void; stop(): void } | undefined;
} = { edits: undefined, process: undefined }; // its own: a guest may lend one through `Object.prototype`
