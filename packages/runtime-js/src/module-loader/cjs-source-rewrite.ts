import { primordials } from '@riftydev/io';

const { ArrayPrototypeSort, ObjectKeys, StringPrototypeSlice, StringPrototypeStartsWith } =
  primordials;
const create = Object.create;
const indexOf: (text: string, search: string, from: number) => number =
  Function.prototype.call.bind(String.prototype.indexOf);

export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface SourceHelperNames {
  unique(base: string): string;
  sameLength(length: number): string;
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
    /**
     * A helper name exactly `length` characters long, absent from `source`: a
     * rewrite of an identifier that long keeps every column after it (Node's
     * frames point there).
     */
    sameLength(length: number): string {
      for (let n = 0; ; n += 1) {
        const candidate = `$r${n.toString(36).padStart(length - 2, '0')}`;
        if (!used.has(candidate) && !source.includes(candidate)) {
          used.add(candidate);
          return candidate;
        }
      }
    },
  };
}

/**
 * What `compileCjsSource` compiles: its helper names and its rewrite — `imports` the edits of the
 * source, then `functions` those of that result (each absent: none).
 */
export interface CjsAnalysis {
  readonly helpers: readonly string[];
  readonly imports?: readonly Edit[] | undefined;
  readonly functions?: readonly Edit[] | undefined;
}

/** The text an analysis compiles. */
export function analyzedCjsSource(sourceText: string, analysis: CjsAnalysis): string {
  const imported = analysis.imports ? applyEdits(sourceText, analysis.imports) : sourceText;
  return analysis.functions ? applyEdits(imported, analysis.functions) : imported;
}

export function applyEdits(source: string, edits: readonly Edit[]): string {
  let out = '';
  let pos = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    out += source.slice(pos, edit.start);
    out += edit.text;
    pos = edit.end;
  }
  return out + source.slice(pos);
}

// Both compilers close over the child's own aliases outside the guest body.
export const CHILD_GLOBALS =
  '{process,globalThis,global,performance,Performance,PerformanceEntry,PerformanceMark,PerformanceMeasure,PerformanceObserver,PerformanceObserverEntryList,PerformanceResourceTiming,CompressionStream,DecompressionStream,structuredClone,MessageChannel}';

export function cjsHelperNames(source: string, child: boolean): [string, string, string, string] {
  const names = createSourceHelperNames(source);
  const dynamic = names.unique('__riftyDynamicImport');
  let key = names.unique('__riftyGlobalKey');
  // The child factory's "this.eval=" is three columns wider than "return ".
  if (child) key = names.sameLength(key.length - 3);
  const routed = names.sameLength('Function'.length);
  return [dynamic, routed, key, 'Function'];
}
