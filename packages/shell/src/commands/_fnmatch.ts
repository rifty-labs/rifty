/**
 * glibc's `fnmatch(3)` without flags, as grep's `--include` uses it: `*` takes a `/` too. What does
 * not match by characters is tried by bytes: `?` and `[!a-z]` take half of an `é` as well.
 */

import { type CharTest, type RegexNode, charClass } from './_posix-regex.ts';
import { lineMatcher } from './_regex-match.ts';
import { enc } from './_shared.ts';

const lower = (c: number): number => String.fromCodePoint(c).toLowerCase().codePointAt(0)!;

/** The UTF-8 bytes of `text`, each as one character. */
const bytesOf = (text: string): string =>
  Array.from(enc.encode(text), (byte) => String.fromCharCode(byte)).join('');

/** Whether a whole name matches `glob`. */
export function fnmatch(glob: string, ignoreCase = false): (name: string) => boolean {
  const beyond = /[^\0-\x7f]/u;
  const byCharacter = matcher(glob, ignoreCase, false);
  let byByte: ((name: string) => boolean) | undefined;
  return (name) => {
    if (byCharacter(name)) return true;
    // In ASCII the two are one.
    if (!beyond.test(name) && !beyond.test(glob)) return false;
    byByte ??= matcher(bytesOf(glob), ignoreCase, true);
    return byByte(bytesOf(name));
  };
}

/** `bytes`: the characters are bytes; one above ASCII is in no class and has no case. */
function matcher(glob: string, ignoreCase: boolean, bytes: boolean): (name: string) => boolean {
  const chars = [...glob];
  const known = (c: number): boolean => !bytes || c < 0x80;
  const cased = (c: number): number => (ignoreCase && known(c) ? lower(c) : c);
  const code = (char: string): number => cased(char.codePointAt(0)!);
  const items: RegexNode[] = [{ kind: 'assert', what: 'line-start' }];
  const char = (test: CharTest) => items.push({ kind: 'char', test });
  const plain = (text: string) => char((c) => cased(c) === code(text));
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === '*') {
      const item: RegexNode = { kind: 'char', test: () => true };
      items.push({ kind: 'repeat', item, min: 0, max: Number.POSITIVE_INFINITY });
    } else if (c === '?') char(() => true);
    else if (c === '\\') {
      const quoted = chars[++i];
      if (quoted === undefined) return () => false;
      plain(quoted);
    } else if (c === '[') {
      const set = readSet(chars, i + 1, cased, known);
      if (set === 'nothing') return () => false;
      if (set === null) plain('[');
      else {
        char((x) => set.has(x) !== set.negate);
        i = set.end;
      }
    } else plain(c);
  }
  items.push({ kind: 'assert', what: 'line-end' });
  const whole = lineMatcher([{ kind: 'cat', items }]);
  return (name) => whole.test(name);
}

interface CharSet {
  readonly negate: boolean;
  readonly has: CharTest;
  /** Where its `]` stands. */
  readonly end: number;
}

/**
 * The set whose `[` stands before `from`; `null`: it has no end, so the `[` is a plain character;
 * `nothing`: a `[.` in it has no end, and glibc matches no name.
 */
function readSet(
  chars: readonly string[],
  from: number,
  cased: (c: number) => number,
  known: CharTest,
): CharSet | 'nothing' | null {
  const code = (char: string): number => cased(char.codePointAt(0)!);
  const negate = chars[from] === '!' || chars[from] === '^';
  const first = negate ? from + 1 : from;
  /** `null`: a class or `[.ab.]` glibc does not know; it ends the match, `[!…]` too. */
  const tests: (CharTest | null)[] = [];
  let i = first;
  /** What stands before `type]` from `i`, `i` moved past it; `undefined`: no such end. */
  const inside = (type: string): string | undefined => {
    const close = chars.findIndex((x, at) => at > i && x === type && chars[at + 1] === ']');
    if (close === -1) return undefined;
    const name = chars.slice(i + 1, close).join('');
    i = close + 2;
    return name;
  };
  /** An end of a range: a character or `[.x.]`; a name of more is `unknown`. */
  const end = (): { readonly c: number; readonly raw?: number } | 'unknown' | 'nothing' | null => {
    const c = chars[i++];
    if (c === '\\') return chars[i] === undefined ? null : { c: code(chars[i++]!) };
    if (c === '[' && chars[i] === '.') {
      const name = inside('.');
      if (name === undefined) return 'nothing';
      const raw = name.codePointAt(0);
      return raw === undefined || [...name].length > 1 ? 'unknown' : { c: raw, raw };
    }
    return c === undefined ? null : { c: code(c) };
  };
  while (chars[i] !== ']' || i === first) {
    if (chars[i] === '[' && (chars[i + 1] === ':' || chars[i + 1] === '=')) {
      const start = i;
      const type = chars[++i]!;
      const name = inside(type);
      if (type === ':' && name !== undefined && /^[a-z]*$/u.test(name)) {
        const test = charClass(name);
        tests.push(test ? (c) => known(c) && test(c) : null);
        continue;
      }
      if (type === '=' && name !== undefined && [...name].length === 1) {
        tests.push((c) => c === name.codePointAt(0));
        continue;
      }
      i = start;
    }
    const low = end();
    if (low === null || low === 'nothing') return low;
    const ranges = chars[i] === '-' && chars[i + 1] !== undefined && chars[i + 1] !== ']';
    if (low === 'unknown') tests.push(null);
    else if (!ranges) {
      const { c, raw } = low;
      if (raw === undefined) tests.push((x) => cased(x) === c);
      // glibc loses the `x` of `[[.x.]-]`.
      else if (chars[i] !== '-') tests.push((x) => x === raw);
    }
    if (!ranges) continue;
    i++;
    const high = end();
    if (high === null || high === 'nothing') return high;
    if (high === 'unknown') tests.push(null);
    // `[z-a]`: no character is in it.
    else if (low !== 'unknown') tests.push((c) => cased(c) >= low.c && cased(c) <= high.c);
  }
  const has: CharTest = (c) => {
    const first = tests.find((test) => test === null || test(c));
    return first === null ? negate : first !== undefined;
  };
  return { negate, has, end: i };
}
