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
export const CHILD_GLOBALS = '{process,globalThis,global}';

export function cjsHelperNames(
  source: string,
  child: boolean,
): [string, string, string, ...string[]] {
  const helperNames = createSourceHelperNames(source);
  let dynamic = helperNames.unique('__riftyDynamicImport');
  let key = helperNames.unique('__riftyGlobalKey');
  // CJS line-one offsets are keyed by filename. Fit the extra parameter within
  // the original prefix and keep the rewritten Function identifier eight columns.
  if (child) {
    const width = dynamic.length + key.length - CHILD_GLOBALS.length - 1;
    dynamic = helperNames.sameLength(Math.floor(width / 2));
    key = helperNames.sameLength(width - dynamic.length);
  }
  const routed = helperNames.sameLength('Function'.length);
  const names: [string, string, string, ...string[]] = [dynamic, routed, key, 'Function'];
  if (child) names.push(CHILD_GLOBALS);
  return names;
}
