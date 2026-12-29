import type { EsmEdit } from './esm-edits.ts';

/** The edits that stand outside every other one of the same range, and those inside. */
export type CoverageEdits = readonly [outer: readonly EsmEdit[], inner: readonly EsmEdit[]];

/**
 * The counters of a program that measures its coverage: set by the first
 * `Profiler.startPreciseCoverage` (`v8-coverage/profiler.ts`), empty otherwise. Asked where a body is
 * rendered, after what is kept for another run (ADR-0631, ADR-0636) was: no plan holds a counter.
 */
export const coverage: {
  edits:
    | ((source: string, file: string, module: boolean, head?: number) => CoverageEdits | undefined)
    | undefined;
  /** The process that measures: with its end nothing is counted any more. */
  of: object | undefined;
  /** `NODE_V8_COVERAGE`'s: the file of what ran since the last one; after `stop` there is none. */
  process: { write(): void; stop(): void } | undefined;
  /** A text of this realm holds counters. */
  counted: boolean;
} = { edits: undefined, of: undefined, process: undefined, counted: false }; // its own: a guest may lend one through `Object.prototype`

/** `process` ends: its last file is written, but for `abort`, and its realm may run another. */
export function endCoverage(process: object, writes = true): void {
  if (coverage.of !== process) return;
  if (writes) coverage.process?.write();
  coverage.process = coverage.edits = undefined;
}
