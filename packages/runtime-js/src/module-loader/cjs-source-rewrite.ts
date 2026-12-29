import { primordials } from '@riftydev/io';
import { coverage } from './coverage-edits.ts';
import { type EsmEdit, type Undo, applyEdits } from './esm-edits.ts';

const { ArrayPrototypeSort, ObjectKeys, StringPrototypeSlice, StringPrototypeStartsWith } =
  primordials;
const create = Object.create;
const padStart = primordials.StringPrototypePadStart as (
  text: string,
  length: number,
  fill: string,
) => string;
const indexOf: (text: string, search: string, from: number) => number =
  Function.prototype.call.bind(String.prototype.indexOf);

export interface SourceHelperNames {
  unique(base: string): string;
  /**
   * The name for a word the rewrite takes over. As long as the word: columns after it stay the
   * source's. `Function#toString` gives the word back (`internal/async-context-text.ts`).
   */
  sourceWord(word: 'import' | 'Function'): string;
}

/** `source` with `\u` escapes decoded: an escaped identifier names the same binding. */
function decodedNames(source: string): string {
  if (!source.includes('\\u')) return source;
  return source.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/gu, (escape, braced, plain) => {
    const code = Number.parseInt((braced ?? plain) as string, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

function digitTailStart(text: string): number {
  let i = text.length;
  while (i > 0 && isDigit(text[i - 1])) i--;
  return i;
}

function hasDigitTailWithPrefix(sortedTails: readonly string[], digits: string): boolean {
  let lo = 0;
  let hi = sortedTails.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = sortedTails[mid];
    if (item !== undefined && item < digits) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= sortedTails.length) return false;
  const tail = sortedTails[lo];
  return tail !== undefined && StringPrototypeStartsWith(tail, digits);
}

/**
 * Decodes `\u` escapes in `sourceText` once for picking collision-free helper
 * names. Callers must drop the returned handle after picking names so the
 * decoded source is not retained past compilation.
 */
export function createSourceHelperNames(sourceText: string): SourceHelperNames {
  const source = decodedNames(sourceText);
  const used = new Set<string>();
  const prefixDigitTails: Record<string, readonly string[]> = create(null);

  function digitTailsFor(prefix: string): readonly string[] {
    const cached = prefixDigitTails[prefix];
    if (cached !== undefined) return cached;
    const seen: Record<string, true> = create(null);
    let at = indexOf(source, prefix, 0);
    while (at !== -1) {
      const start = at + prefix.length;
      let end = start;
      while (end < source.length && isDigit(source[end])) end++;
      if (end > start) seen[StringPrototypeSlice(source, start, end)] = true;
      at = indexOf(source, prefix, at + 1);
    }
    const tails = ArrayPrototypeSort(ObjectKeys(seen));
    prefixDigitTails[prefix] = tails;
    return tails;
  }

  return {
    unique(base: string): string {
      const split = digitTailStart(base);
      if (split > 0 && split < base.length) {
        const prefix = StringPrototypeSlice(base, 0, split);
        const baseDigits = StringPrototypeSlice(base, split);
        const tails = digitTailsFor(prefix);
        let digits = baseDigits;
        let candidate = base;
        let suffix = 0;
        while (used.has(candidate) || hasDigitTailWithPrefix(tails, digits)) {
          suffix++;
          digits = `${baseDigits}${suffix}`;
          candidate = `${prefix}${digits}`;
        }
        used.add(candidate);
        return candidate;
      }
      let candidate = base;
      let suffix = 0;
      while (used.has(candidate) || source.includes(candidate)) {
        suffix++;
        candidate = `${base}${suffix}`;
      }
      used.add(candidate);
      return candidate;
    },
    sourceWord(word) {
      const tail = StringPrototypeSlice(word, 1);
      let longest = 0;
      for (let at = indexOf(source, tail, 0); at !== -1; at = indexOf(source, tail, at + 1)) {
        let from = at;
        while (source[from - 1] === 'ª') from--;
        if (at - from > longest) longest = at - from;
      }
      return padStart(tail, longest + word.length, 'ª');
    },
  };
}

/** What `compileCjsSource` compiles: its helper names and the source's edits (absent: none). */
export interface CjsAnalysis {
  readonly helpers: readonly [string, string];
  /** The outermost first: `applyEdits` over them as one producer. */
  readonly edits?: readonly EsmEdit[] | undefined;
}

/** The text an analysis compiles, and where its columns leave the source's. */
export function analyzedCjsSource(
  sourceText: string,
  analysis: CjsAnalysis,
  /** Given where the text runs, not where it is analysed ahead. */
  filename?: string,
): { source: string; shifts: readonly number[]; undo: Undo } {
  const counters =
    filename === undefined ? undefined : coverage.edits?.(sourceText, filename, false);
  if (!analysis.edits && !counters) return { source: sourceText, shifts: [], undo: [] };
  const edits = analysis.edits ?? [];
  const producers = counters ? [counters[0], edits, counters[1]] : [edits];
  const { body, columnShifts, undo } = applyEdits(sourceText, producers);
  return { source: body, shifts: columnShifts, undo };
}

// Both compilers close over the child's own aliases outside the guest body.
export const CHILD_GLOBALS =
  '{process,globalThis,global,performance,Performance,PerformanceEntry,PerformanceMark,PerformanceMeasure,PerformanceObserver,PerformanceObserverEntryList,PerformanceResourceTiming,CompressionStream,DecompressionStream,structuredClone,MessageChannel}';

/** The factory's helper parameters: dynamic import, the module's routed `Function`. */
export function cjsHelperNames(source: string): [string, string] {
  const names = createSourceHelperNames(source);
  return [names.sourceWord('import'), names.sourceWord('Function')];
}
