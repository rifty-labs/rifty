/** One path segment. A backslash quotes the next character, including in a bracket expression. */
import { escapeRegExp } from './_shared.ts';

/**
 * `true` iff `pattern` contains an unquoted, unescaped `*`, `?`, or complete `[…]`.
 * Quoted characters are literal; an unquoted `\` escapes the next character.
 */
export function hasGlobMeta(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '\\') {
      i++; // unquoted backslash escapes the next char
      continue;
    }
    if (c === '*' || c === '?') return true;
    if (c === '[' && findClassEnd(pattern, i) !== -1) return true;
  }
  return false;
}

export interface PatternOptions {
  /** One path segment: nothing matches a `/`. */
  readonly path: boolean;
  /** `*` takes as little as it can. */
  readonly lazy?: boolean;
  /** dash's: classes such as `[:alpha:]` hold ASCII only, `[^a]` negates nothing. */
  readonly dash?: boolean;
  /** bash's own classes too: `[:word:]`, `[:ascii:]`. */
  readonly bash?: boolean;
  /** git's: `[t-i]`, a range that runs backwards, holds its first character. */
  readonly git?: boolean;
  /**
   * For a search from any start: where the text before the first `*` matches and the rest does not,
   * the group `none` is set. No later start can match then. `$`: up to the end.
   */
  readonly search?: '' | '$';
}

/**
 * Translate a pattern into RegExp source (flag `u`). `*`, `?`, `[…]` (`!`/`^` negate when
 * unquoted). An unterminated `[` is literal. Quoted characters are always literal; an
 * unquoted `\` escapes the next char literally.
 *
 * What stands between two `*` is taken where it first occurs and never tried again (a lookahead
 * is atomic): every `*` that could give back would multiply the time.
 */
export function patternSource(pattern: string, options: PatternOptions): string {
  const any = options.path ? '[^/]' : '[^]';
  let src = '';
  /** What stands before each `*`. */
  const before: string[] = [];
  const whole = (last: string): string => {
    const { search } = options;
    if (before.length === 0) return last + (search ?? '');
    const [first, ...middle] = before;
    const taken = middle
      .filter((text) => text !== '')
      .map((text, k) => `(?=(?<m${k}>${any}*?${text}))\\k<m${k}>`);
    const rest = `${taken.join('')}${any}*${options.lazy ? '?' : ''}${last}`;
    return search === undefined ? `${first}${rest}` : `${first}(?:${rest}${search}|(?<none>))`;
  };
  let i = 0;
  const n = pattern.length;
  while (i < n) {
    const c = pattern[i]!;
    if (c === '\\') {
      const nextCp = pattern.codePointAt(i + 1);
      // A dangling pattern escape (from an unquoted expansion) names no file; in a text it is itself.
      if (nextCp === undefined) return options.path ? '(?!)' : whole(`${src}\\\\`);
      const next = String.fromCodePoint(nextCp);
      src += escapeRegExp(next);
      i += 1 + next.length;
      continue;
    }
    if (c === '*') {
      before.push(src);
      src = '';
      i++;
      continue;
    }
    if (c === '?') {
      src += any;
      i++;
      continue;
    }
    if (c === '[') {
      const close = findClassEnd(pattern, i);
      if (close === -1) {
        src += '\\[';
        i++;
        continue;
      }
      src += classToRegExp(pattern, i + 1, close, options);
      i = close + 1;
      continue;
    }
    src += escapeRegExp(c);
    i++;
  }
  return whole(src);
}

/** `[:name:]` inside a bracket expression. */
const CLASS = /\[:([a-z]+):\]/uy;
/** Not the no-break ones. */
const SPACES = '\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u205f\\u3000';
const CLASSES: Readonly<Record<string, readonly [ascii: string, unicode: string]>> = {
  alpha: ['a-zA-Z', '\\p{L}\\p{Nl}'],
  digit: ['0-9', '0-9'],
  alnum: ['a-zA-Z0-9', '\\p{L}\\p{Nd}\\p{Nl}'],
  upper: ['A-Z', '\\p{Lu}'],
  lower: ['a-z', '\\p{Ll}'],
  space: [' \\t\\n\\v\\f\\r', ` \\t\\n\\v\\f\\r${SPACES}`],
  blank: [' \\t', ` \\t${SPACES}`],
  punct: ['!-\\/:-@\\[-`\\{-~', '!-\\/:-@\\[-`\\{-~\\p{P}\\p{S}\\p{M}\\p{No}'],
  cntrl: ['\\0-\\x1f\\x7f', '\\0-\\x1f\\x7f'],
  graph: ['!-~', '!-~\\p{L}\\p{N}\\p{P}\\p{S}\\p{M}'],
  print: [' -~', ` -~\\p{L}\\p{N}\\p{P}\\p{S}\\p{M}${SPACES}`],
  xdigit: ['0-9a-fA-F', '0-9a-fA-F'],
};
const BASH_CLASSES: typeof CLASSES = {
  word: ['', '\\w\\p{L}\\p{Nd}\\p{Nl}'],
  ascii: ['', '\\0-\\x7f'],
};
function classAt(pattern: string, at: number): { name: string; length: number } | undefined {
  CLASS.lastIndex = at;
  const found = CLASS.exec(pattern);
  return found ? { name: found[1]!, length: found[0].length } : undefined;
}

/**
 * Index of the unquoted `]` closing the class opened at `open` (`pattern[open] === '['`),
 * or -1 if none. A leading unquoted `]` (or right after unquoted `!`/`^`) is a literal member.
 */
export function findClassEnd(pattern: string, open: number): number {
  let i = open + 1;
  if (i < pattern.length && (pattern[i] === '!' || pattern[i] === '^')) {
    i++;
  }
  if (i < pattern.length && pattern[i] === ']') {
    i++; // leading unquoted ] is a member
  }
  for (; i < pattern.length; i++) {
    if (pattern[i] === '\\') {
      i++;
      continue;
    }
    const named = classAt(pattern, i);
    if (named) i += named.length - 1;
    else if (pattern[i] === ']') return i;
  }
  return -1;
}

/** Build a RegExp char-class source from `pattern.slice(start, end)` honoring per-char quoting. */
function classToRegExp(
  pattern: string,
  start: number,
  end: number,
  { path, dash, bash, git }: PatternOptions,
): string {
  let i = start;
  let negate = false;
  if (i < end && (pattern[i] === '!' || (pattern[i] === '^' && !dash))) {
    negate = true;
    i++;
  }
  const nextChar = (): string => {
    if (pattern[i] === '\\' && i + 1 < end) {
      i++;
    }
    const ch = String.fromCodePoint(pattern.codePointAt(i)!);
    i += ch.length;
    return ch;
  };
  let inner = '';
  while (i < end) {
    const named = classAt(pattern, i);
    if (named) {
      // An unknown name holds nothing.
      inner +=
        (CLASSES[named.name] ?? ((bash && BASH_CLASSES[named.name]) || []))[dash ? 0 : 1] ?? '';
      i += named.length;
      continue;
    }
    const first = nextChar();
    // Range a-z: only when `-` is unquoted and followed by an end char.
    if (i + 1 < end && pattern[i] === '-') {
      i++; // consume '-'
      const last = nextChar();
      // A range that runs backwards holds nothing.
      if (first.codePointAt(0)! <= last.codePointAt(0)!)
        inner += `${escapeClassChar(first)}-${escapeClassChar(last)}`;
      else if (git) inner += escapeClassChar(first);
      continue;
    }
    inner += escapeClassChar(first);
  }
  // `[^a]` never matches a path separator.
  return negate ? `[^${path ? '/' : ''}${inner}]` : `[${inner}]`;
}

/** Escape a char for use inside a RegExp `[…]` (only `]`, `\`, `^`, `-` matter). */
function escapeClassChar(c: string): string {
  return /[\]\\^-]/.test(c) ? `\\${c}` : c;
}

/**
 * Match ONE path segment `name` against a glob `pattern`. Anchored: the whole
 * name must match. `/` never matches `*`/`?`/`[…]` (single-segment scope).
 */
export function matchSegment(pattern: string, name: string, bash = false): boolean {
  return new RegExp(`^${patternSource(pattern, { path: true, bash })}$`, 'u').test(name);
}
