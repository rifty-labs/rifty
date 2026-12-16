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

/**
 * Translate ONE glob segment into an anchored RegExp source. `*` -> `[^/]*`,
 * `?` -> `[^/]`, `[…]` -> a char class (`!`/`^` negate when unquoted). An
 * unterminated `[` is literal. Quoted characters are always literal; an
 * unquoted `\` escapes the next char literally.
 */
function segmentToRegExpSource(pattern: string): string {
  let src = '';
  let i = 0;
  const n = pattern.length;
  while (i < n) {
    const c = pattern[i]!;
    if (c === '\\') {
      const nextCp = pattern.codePointAt(i + 1);
      // A dangling pattern escape (from an unquoted expansion) matches nothing.
      if (nextCp === undefined) return '(?!)';
      const next = String.fromCodePoint(nextCp);
      src += escapeRegExp(next);
      i += 1 + next.length;
      continue;
    }
    if (c === '*') {
      src += '[^/]*';
      i++;
      continue;
    }
    if (c === '?') {
      src += '[^/]';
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
      src += classToRegExp(pattern, i + 1, close);
      i = close + 1;
      continue;
    }
    src += escapeRegExp(c);
    i++;
  }
  return `^${src}$`;
}

/**
 * Index of the unquoted `]` closing the class opened at `open` (`pattern[open] === '['`),
 * or -1 if none. A leading unquoted `]` (or right after unquoted `!`/`^`) is a literal member.
 */
function findClassEnd(pattern: string, open: number): number {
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
    if (pattern[i] === ']') return i;
  }
  return -1;
}

/** Build a RegExp char-class source from `pattern.slice(start, end)` honoring per-char quoting. */
function classToRegExp(pattern: string, start: number, end: number): string {
  let i = start;
  let negate = false;
  if (i < end && (pattern[i] === '!' || pattern[i] === '^')) {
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
    const first = nextChar();
    // Range a-z: only when `-` is unquoted and followed by an end char.
    if (i + 1 < end && pattern[i] === '-') {
      i++; // consume '-'
      inner += `${escapeClassChar(first)}-${escapeClassChar(nextChar())}`;
      continue;
    }
    inner += escapeClassChar(first);
  }
  // Exclude `/` from a negated class so `[^a]` never matches a path separator.
  return negate ? `[^/${inner}]` : `[${inner}]`;
}

/** Escape a char for use inside a RegExp `[…]` (only `]`, `\`, `^`, `-` matter). */
function escapeClassChar(c: string): string {
  return /[\]\\^-]/.test(c) ? `\\${c}` : c;
}

/**
 * Match ONE path segment `name` against a glob `pattern`. Anchored: the whole
 * name must match. `/` never matches `*`/`?`/`[…]` (single-segment scope).
 */
export function matchSegment(pattern: string, name: string): boolean {
  return new RegExp(segmentToRegExpSource(pattern), 'u').test(name);
}
