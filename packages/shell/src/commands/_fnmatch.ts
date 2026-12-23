/** glibc's `fnmatch(3)` without flags, as grep's `--include` uses it: `*` takes a `/` too. */

import { type CharTest, type RegexNode, charClass } from './_posix-regex.ts';
import { lineMatcher } from './_regex-match.ts';

const lower = (c: number): number => String.fromCodePoint(c).toLowerCase().codePointAt(0)!;

/** Whether a whole name matches `glob`. */
export function fnmatch(glob: string, ignoreCase = false): (name: string) => boolean {
  const chars = [...glob];
  const cased = ignoreCase ? lower : (c: number): number => c;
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
      const set = readSet(chars, i + 1, cased);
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

/** The set whose `[` stands before `from`; `null`: it has no end, so the `[` is a plain character. */
function readSet(
  chars: readonly string[],
  from: number,
  cased: (c: number) => number,
): CharSet | null {
  const code = (char: string): number => cased(char.codePointAt(0)!);
  const negate = chars[from] === '!' || chars[from] === '^';
  const first = negate ? from + 1 : from;
  /** `null`: a class glibc does not know; it ends the match, `[!…]` too. */
  const tests: (CharTest | null)[] = [];
  let i = first;
  /** A member: a character, or a class; `null`: the set ends inside it. */
  const member = (): number | CharTest | 'unknown' | null => {
    const c = chars[i++];
    if (c === '\\') return chars[i] === undefined ? null : code(chars[i++]!);
    const type = chars[i];
    if (c === '[' && type !== undefined && ':.='.includes(type)) {
      const close = chars.findIndex((x, at) => at > i && x === type && chars[at + 1] === ']');
      const name = chars.slice(i + 1, close).join('');
      if (close !== -1) {
        i = close + 2;
        return type === ':' ? (charClass(name) ?? 'unknown') : code(name);
      }
    }
    return c === undefined ? null : code(c);
  };
  while (chars[i] !== ']' || i === first) {
    const low = member();
    if (low === null) return null;
    if (low === 'unknown') tests.push(null);
    else if (typeof low !== 'number') tests.push(low);
    else if (chars[i] === '-' && chars[i + 1] !== undefined && chars[i + 1] !== ']') {
      i++;
      const high = member();
      if (high === null) return null;
      // `[z-a]`: no character is in it.
      if (typeof high === 'number') tests.push((c) => cased(c) >= low && cased(c) <= high);
    } else tests.push((c) => cased(c) === low);
  }
  const has: CharTest = (c) => {
    const first = tests.find((test) => test === null || test(c));
    return first === null ? negate : first !== undefined;
  };
  return { negate, has, end: i };
}
