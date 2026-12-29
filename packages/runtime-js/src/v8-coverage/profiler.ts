/** What `Profiler` answers for precise coverage, from the counters of `ranges.ts`. */
import { asyncContext } from '@riftydev/io/internal';
import type { Options } from 'acorn';
import { installMark, markOf } from '../module-loader/async-context-rewrite.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import type { EsmEdit } from '../module-loader/esm-edits.ts';
import { type FunctionCoverage, collectCoverage } from './collect.ts';
import { type CoveredFunction, planCoverage } from './ranges.ts';

export interface ScriptCoverage {
  scriptId: string;
  url: string;
  functions: FunctionCoverage[];
}

interface Script {
  readonly id: number;
  readonly url: string;
  readonly source: string;
  readonly base: number;
  readonly functions: readonly CoveredFunction[];
  readonly edits: readonly EsmEdit[];
  readonly ran: Set<CoveredFunction>;
}

const cell = asyncContext as typeof asyncContext & {
  /** Every script's counters, one after another. */
  k: Float64Array;
  /** Counts a function that goes on after an `await` or a `yield`. */
  j: unknown;
  /** Counts a link of an optional chain that has an object. */
  l: unknown;
  /** Takes back the count of what follows a `for…in` over nothing. */
  v: unknown;
};
const FIRST: EsmEdit[] = [{ start: 0, end: 1, open: 'ª', close: '' }];

const scripts = new Map<string, Script>();
let used = 0;
let ids = 0;

function edits(text: string, file: string, module: boolean, head = 0): readonly EsmEdit[] {
  const source = head ? text.slice(head, -3) : text;
  const url =
    file[0] === '/' ? `file://${encodeURI(file).replace(/[?#]/g, encodeURIComponent)}` : file;
  const key = `${url}\n${source}`;
  let script = scripts.get(key);
  if (!script) {
    let plan: ReturnType<typeof planCoverage>;
    try {
      plan = planCoverage(
        source,
        markOf(text),
        module
          ? { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true }
          : ({
              ecmaVersion: 'latest',
              sourceType: 'script',
              allowAwaitOutsideFunction: false,
              allowReturnOutsideFunction: true,
              allowNewTargetOutsideFunction: true,
              allowSuperOutsideMethod: true,
              allowHashBang: true,
            } as Options),
        used,
      );
    } catch (error) {
      // The engine reports the one; the other is an expression nested deeper than the parser's stack.
      if (error instanceof SyntaxError || error instanceof RangeError) return [];
      throw error;
    }
    script = { id: ++ids, url, source, base: used, ...plan, ran: new Set() };
    used += plan.counters;
    if (used > cell.k.length) {
      const grown = new Float64Array(used * 2);
      grown.set(cell.k);
      cell.k = grown;
    }
    scripts.set(key, script);
  }
  if (source.length > 0) installMark(text, FIRST);
  if (!head) return script.edits;
  return script.edits.map((edit) => ({
    ...edit,
    start: edit.start + head,
    end: edit.end + head,
  }));
}

export function startPreciseCoverage(): void {
  if (coverage.edits) return;
  // A script of an earlier measurement may still run, with the places it was compiled with.
  if (scripts.size > 0) for (const { ran } of scripts.values()) ran.clear();
  cell.k = new Float64Array(Math.max(used * 2, 1 << 16));
  cell.j = class {
    ª: unknown;
    constructor(at: number, value: unknown) {
      (cell.k[at] as number)++;
      this.ª = value;
    }
  };
  cell.l = class {
    ª: unknown;
    constructor(at: number, value: unknown) {
      if (value !== undefined && value !== null) (cell.k[at] as number)++;
      this.ª = value;
    }
  };
  cell.v = class {
    ª: unknown;
    constructor(at: number, value: unknown) {
      if (value === undefined || value === null) (cell.k[at] as number)--;
      this.ª = value;
    }
  };
  coverage.edits = edits;
}

/** As V8's: what ran since the last take, the counters at 0 again. */
export function takePreciseCoverage(): ScriptCoverage[] {
  const result: ScriptCoverage[] = [];
  for (const { id, url, base, functions, ran } of scripts.values()) {
    const covered = collectCoverage(functions, cell.k, base, ran);
    if (covered.length > 0) result.push({ scriptId: `${id}`, url, functions: covered });
  }
  cell.k.fill(0);
  return result;
}

/** What already runs goes on counting; nothing reads it. */
export function stopPreciseCoverage(): void {
  coverage.edits = undefined;
}
export const isCovering = (): boolean => coverage.edits !== undefined;
