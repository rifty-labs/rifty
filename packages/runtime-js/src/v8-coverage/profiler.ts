/** What `Profiler` answers for precise coverage, from the counters of `ranges.ts`. */
import { asyncContext } from '@riftydev/io/internal';
import type { Options } from 'acorn';
import { installMark, markOf } from '../module-loader/async-context-rewrite.ts';
import { type CoverageEdits, coverage } from '../module-loader/coverage-edits.ts';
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
  readonly edits: CoverageEdits;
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
  /** Spreads into no argument, whatever a program made of `Array.prototype`. */
  h: unknown;
};
const FIRST: EsmEdit[] = [{ start: 0, end: 1, open: 'ª', close: '' }];

/** From the first start: this is part of `node-members.js`, which a program without a `Map` may load too. */
let scripts: Map<string, Script>;
let used = 0;
let ids = 0;
/** At a start of what is started: V8 counts the calls anew, and goes on with the blocks. */
let before: Float64Array | undefined;

function edits(text: string, file: string, module: boolean, head = 0): CoverageEdits | undefined {
  const source = head ? text.slice(head, -3) : text;
  const url =
    file[0] === '/' ? `file://${encodeURI(file).replace(/[?#]/g, encodeURIComponent)}` : file;
  // Whole: of one body with other parameters V8 makes another script, and the names in it are others.
  const key = `${url}\n${text}`;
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
      if (error instanceof SyntaxError || error instanceof RangeError) return undefined;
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
    // Of imports alone, say. A function's body of nothing V8 leaves out.
    if (plan.silent && !head) cell.k[script.base] = 1;
  }
  if (source.length > 0) installMark(text, FIRST);
  if (!head) return script.edits;
  const moved = (all: readonly EsmEdit[]): readonly EsmEdit[] =>
    all.map((edit) => ({ ...edit, start: edit.start + head, end: edit.end + head }));
  return [moved(script.edits[0]), moved(script.edits[1])];
}

/** `of`: the process it measures. */
export function startPreciseCoverage(of?: object): void {
  if (coverage.edits) {
    before = cell.k.slice();
    return;
  }
  before = undefined;
  scripts ??= new Map();
  if (scripts.size > 0) for (const { ran } of scripts.values()) ran.clear();
  coverage.of = of;
  coverage.counted = true;
  // A script of an earlier measurement may still run, with the places it was compiled with.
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
  const done = { done: true };
  cell.h = { __proto__: null, [Symbol.iterator]: () => ({ __proto__: null, next: () => done }) };
  coverage.edits = edits;
}

/** As V8's: what ran since the last take, the counters at 0 again. */
export function takePreciseCoverage(): ScriptCoverage[] {
  const result: ScriptCoverage[] = [];
  for (const { id, url, base, functions, ran } of scripts.values()) {
    const covered = collectCoverage(functions, cell.k, base, ran, before);
    if (covered.length > 0) result.push({ scriptId: `${id}`, url, functions: covered });
  }
  cell.k.fill(0);
  before = undefined;
  return result;
}

/** What already runs goes on counting; nothing reads it. */
export function stopPreciseCoverage(): void {
  coverage.edits = undefined;
  coverage.of = undefined;
}
export const isCovering = (): boolean => coverage.edits !== undefined;
