import { primordials } from '@riftydev/io';

const charCode = primordials.StringPrototypeCharCodeAt as (text: string, at: number) => number;
const indexOf = primordials.StringPrototypeIndexOf as (
  text: string,
  part: string,
  from: number,
) => number;
const PAREN = 0x28;
const STAR = 0x2a;
const SLASH = 0x2f;

/** From every index in `from..to` a comment's end is at `to`: one text asked many times is read once. */
interface End {
  from: number;
  to: number;
}
const unread = (): End => ({ from: 0, to: -1 });

/**
 * Where the next token of JavaScript `source` starts at or after `at`: spaces and comments skipped.
 * No `RegExp`: one that matches resets the program's `RegExp.$1`.
 */
export function skipTrivia(source: string, at: number, block = unread(), line = unread()): number {
  let index = at;
  for (;;) {
    while (isSpace(charCode(source, index))) index++;
    if (charCode(source, index) !== SLASH) return index;
    const next = charCode(source, index + 1);
    const start = index + 2;
    if (next === STAR) {
      if (start < block.from || start > block.to) {
        const end = indexOf(source, '*/', start);
        block.from = start;
        block.to = end < 0 ? Number.POSITIVE_INFINITY : end;
      }
      if (block.to === Number.POSITIVE_INFINITY) return index;
      index = block.to + 2;
    } else if (next === SLASH) {
      if (start < line.from || start > line.to) {
        line.from = start;
        line.to = start;
        while (line.to < source.length && !isLineBreak(charCode(source, line.to))) line.to++;
      }
      index = line.to;
    } else return index;
  }
}

/** A `word` of `source` with a parenthesis after it: a call, or the like in a string or a comment. */
export function mayCall(source: string, word: string): boolean {
  let at = indexOf(source, word, 0);
  if (at === -1) return false;
  const block = unread();
  const line = unread();
  for (; at !== -1; at = indexOf(source, word, at + word.length)) {
    if (isWordPart(charCode(source, at - 1))) continue;
    if (charCode(source, skipTrivia(source, at + word.length, block, line)) === PAREN) return true;
  }
  return false;
}

const isLineBreak = (code: number): boolean =>
  code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;

/** `\s`. */
const isSpace = (code: number): boolean =>
  code === 0x20 ||
  (code >= 0x09 && code <= 0x0d) ||
  (code >= 0xa0 &&
    (code === 0xa0 ||
      code === 0x1680 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000 ||
      code === 0xfeff));

/** ASCII only. */
const isWordPart = (code: number): boolean =>
  (code >= 0x61 && code <= 0x7a) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x30 && code <= 0x39) ||
  code === 0x5f ||
  code === 0x24;
