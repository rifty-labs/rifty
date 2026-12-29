/**
 * GNU grep's basic and extended regular expressions (grep 3.12, `C.UTF-8`) as a syntax tree;
 * `_regex-match.ts` runs it. Not a translation to `RegExp`: JS takes the first alternative that
 * matches, POSIX the longest match. Back-references are refused by name.
 */

import { NotImplementedError } from '@riftydev/io';

export type CharTest = (codePoint: number) => boolean;
/** What holds between two characters. */
export type Assertion =
  | 'line-start'
  | 'line-end'
  | 'word-start'
  | 'word-end'
  | 'word-edge'
  | 'no-word-edge';

export type RegexNode =
  /**
   * `text`: the one character it is, when the test is an exact compare. `key`: characters of one
   * key have the same test.
   */
  | {
      readonly kind: 'char';
      readonly test: CharTest;
      readonly text?: string;
      readonly key?: string;
    }
  | { readonly kind: 'assert'; readonly what: Assertion }
  | { readonly kind: 'cat'; readonly items: readonly RegexNode[] }
  | { readonly kind: 'alt'; readonly items: readonly RegexNode[] }
  | {
      readonly kind: 'repeat';
      readonly item: RegexNode;
      readonly min: number;
      readonly max: number;
    };

/** An invalid pattern; the message is grep's. */
export class PatternError extends Error {}

const EMPTY: RegexNode = { kind: 'cat', items: [] };
const RE_DUP_MAX = 0x7fff;

const byProperty = (re: RegExp): CharTest => {
  return (c) => re.test(String.fromCodePoint(c));
};
const alnum = byProperty(/[\p{Alphabetic}\p{Nd}]/u);
const digit: CharTest = (c) => c >= 0x30 && c <= 0x39;
const space = byProperty(/[\t-\r \u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]/u);
const print = byProperty(/[^\p{Cc}\p{Zl}\p{Zp}\p{Cn}\p{Cs}]/u);
/** glibc's `isw*` in `C.UTF-8`, compared with grep over U+0001…U+1FFFF. */
const CLASSES: Readonly<Record<string, CharTest>> = {
  alnum,
  alpha: (c) => alnum(c) && !digit(c),
  blank: byProperty(/[\t \u1680\u2000-\u2006\u2008-\u200a\u205f\u3000]/u),
  cntrl: byProperty(/[\p{Cc}\p{Zl}\p{Zp}]/u),
  digit,
  graph: (c) => print(c) && !space(c),
  lower: byProperty(/[\p{Lowercase}\u01c5\u01c8\u01cb\u01f2]/u),
  print,
  punct: (c) => print(c) && !space(c) && !alnum(c),
  space,
  upper: byProperty(/[\p{Uppercase}\p{Lt}]/u),
  xdigit: byProperty(/[0-9A-Fa-f]/u),
};
export const charClass = (name: string): CharTest | undefined =>
  Object.hasOwn(CLASSES, name) ? CLASSES[name] : undefined;

const ASCII_WORD = Array.from({ length: 128 }, (_, c) => c === 0x5f || alnum(c));
export const isWord: CharTest = (c) => (c < 128 ? ASCII_WORD[c]! : alnum(c));

/** `c` in upper case, as one character. Under `-i` characters are alike when these are. */
function upper(c: number): number {
  const char = String.fromCodePoint(c);
  const [first, more] = char.toUpperCase();
  if (more === undefined) return first!.codePointAt(0)!;
  // JS spells `ᾳ` out as two letters; its one-letter upper case stands 8 or 9 on. `ß` has none.
  const next = [c + 8, c + 9].find((at) => String.fromCodePoint(at).toLowerCase() === char);
  return next ?? c;
}

function charNode(char: string, ignoreCase: boolean): RegexNode {
  const code = char.codePointAt(0)!;
  if (!ignoreCase || (char.toUpperCase() === char && char.toLowerCase() === char)) {
    return { kind: 'char', test: (c) => c === code, text: char, key: char };
  }
  const wanted = upper(code);
  return { kind: 'char', test: (c) => upper(c) === wanted, key: `i${wanted}` };
}

/** `-F`: the characters themselves. */
export function literalNode(text: string, ignoreCase: boolean): RegexNode {
  return { kind: 'cat', items: [...text].map((char) => charNode(char, ignoreCase)) };
}

export interface ParsedPattern {
  readonly node: RegexNode;
  /** grep's warnings, in order. */
  readonly warnings: readonly string[];
  /** Why GNU's match in a line may differ from what it selects the line by; `null`: it does not. */
  readonly unsure: string | null;
  /** Has a letter range, a class or a word assertion: GNU selects lines by the match then. */
  readonly classes: boolean;
  /** `-E` with a `)` that closes nothing: GNU's `-w` and `-x` wrap it wrongly. */
  readonly strayParenthesis: boolean;
}

/** One pattern (no newline in it). Throws {@link PatternError}. */
export function parsePattern(
  source: string,
  extended: boolean,
  ignoreCase: boolean,
  dialect: 'grep' | 'git' = 'grep',
): ParsedPattern {
  const git = dialect === 'git';
  const text = [...source];
  const warnings: string[] = [];
  let unsure: string | null = null;
  let strayParenthesis = false;
  let classes = false;
  let at = 0;
  let groups = 0;
  let depth = 0;

  /** The operator at `at`: `*`, or the one the syntax spells `op` / `\op`. */
  const operator = (): string | null => {
    const c = text[at];
    if (c === undefined) return null;
    if (c === '*') return '*';
    if (extended) return '+?{|()'.includes(c) ? c : null;
    const next = text[at + 1];
    return c === '\\' && next !== undefined && '+?{|()'.includes(next) ? next : null;
  };
  const skip = (op: string): void => {
    at += extended || op === '*' ? 1 : 2;
  };

  /** The bounds of an interval whose `{` is read; `null`: the extended syntax takes it literally. */
  const interval = (atStart: boolean): readonly [number, number] | null => {
    const close = extended ? '}' : '\\}';
    const rest = text.slice(at).join('');
    const m = /^(\d*)(,?)(\d*)/.exec(rest)!;
    const [whole, low, comma, high] = m;
    const valid = (low !== '' || comma !== '') && rest.startsWith(close, whole.length);
    if (!valid) {
      if (!git && extended && (atStart || text[at] !== '}')) return null;
      throw new PatternError(
        (git ? !rest.includes(close) : rest.length === whole.length)
          ? 'Unmatched \\{'
          : 'Invalid content of \\{\\}',
      );
    }
    const min = low === '' ? 0 : Number(low);
    const max = comma === '' ? min : high === '' ? Number.POSITIVE_INFINITY : Number(high);
    if (min > max) throw new PatternError('Invalid content of \\{\\}');
    if (min > RE_DUP_MAX || (max > RE_DUP_MAX && high !== '')) {
      throw new PatternError('Regular expression too big');
    }
    at += whole.length + close.length;
    return [min, max];
  };

  const bracket = (): RegexNode => {
    if (at >= text.length) throw new PatternError('Invalid regular expression');
    const unmatched = () => new PatternError('Unmatched [, [^, [:, [., or [=');
    const negate = text[at] === '^';
    if (negate) {
      at++;
      classes = true;
    }
    const from = at;
    /** Has a range or a class. */
    let ranged = false;
    if (at >= text.length) throw new PatternError('Invalid regular expression');
    const tests: CharTest[] = [];
    const cased = ignoreCase ? upper : (c: number): number => c;
    /** `[:name:]`, `[.x.]`, `[=x=]`; `null`: an ordinary `[`. */
    const special = (): { type: string; name: string } | null => {
      const type = text[at + 1];
      if (text[at] !== '[' || type === undefined || !':.='.includes(type)) return null;
      const body = text.slice(at + 2).join('');
      const end = body.indexOf(`${type}]`);
      if (end === -1) throw unmatched();
      at += 4 + [...body.slice(0, end)].length;
      return { type, name: body.slice(0, end) };
    };
    /** One end of a range, or a member: a character, or a class (no range end). */
    const member = (): number | CharTest => {
      const named = special();
      if (named === null) return text[at++]!.codePointAt(0)!;
      ranged = true;
      if (named.type === ':') {
        if (named.name !== 'digit') classes = true;
        const either = ignoreCase && /^(?:upper|lower)$/.test(named.name);
        const test = charClass(either ? 'alpha' : named.name);
        if (test === undefined) throw new PatternError('Invalid character class name');
        return test;
      }
      if ([...named.name].length !== 1) throw new PatternError('Invalid collation character');
      return named.name.codePointAt(0)!;
    };
    for (let first = true; ; first = false) {
      if (at >= text.length) throw unmatched();
      if (text[at] === ']' && !first) break;
      if (text[at] === '-' && !first && text[at + 1] !== ']') {
        throw new PatternError('Invalid range end');
      }
      const low = member();
      if (text[at] === '-' && at + 1 === text.length) throw unmatched();
      if (text[at] === '-' && text[at + 1] !== ']') {
        at++;
        const high = member();
        ranged = true;
        if (typeof low !== 'number' || typeof high !== 'number') {
          throw new PatternError('Invalid range end');
        }
        if (!digit(low) || !digit(high)) classes = true;
        // Under `-i` both ends are taken in upper case: `[Z-a]` is `[Z-A]`.
        const [first, last] = [cased(low), cased(high)];
        if (first > last) throw new PatternError('Invalid range end');
        tests.push((c) => cased(c) >= first && cased(c) <= last);
      } else tests.push(typeof low === 'number' ? (c) => cased(c) === cased(low) : low);
    }
    const inside = text.slice(from, at).join('');
    at++;
    if (!git && !ranged && /^:.*[^:].*:$/su.test(inside)) {
      throw new PatternError('character class syntax is [[:space:]], not [:space:]');
    }
    const listed: CharTest = (c) => tests.some((test) => test(c));
    return { kind: 'char', test: negate ? (c) => !listed(c) : listed };
  };

  const ASSERTIONS: Readonly<Record<string, Assertion>> = {
    '<': 'word-start',
    '>': 'word-end',
    b: 'word-edge',
    B: 'no-word-edge',
  };

  const escaped = (): RegexNode => {
    const c = text[at++];
    if (c === undefined) throw new PatternError('Trailing backslash');
    if (Object.hasOwn(ASSERTIONS, c)) return { kind: 'assert', what: ASSERTIONS[c]! };
    if (c === '`' || c === "'") {
      throw new NotImplementedError('shell.grep.buffer-anchor', `\\${c} in '${source}'`);
    }
    if (c === 'w') return { kind: 'char', test: isWord };
    if (c === 'W') return { kind: 'char', test: (p) => !isWord(p) };
    if (c === 's') return { kind: 'char', test: space };
    if (c === 'S') return { kind: 'char', test: (p) => !space(p) };
    if (/[1-9]/.test(c)) {
      if (Number(c) > groups) throw new PatternError('Invalid back reference');
      throw new NotImplementedError('shell.grep.back-reference', `\\${c} in '${source}'`);
    }
    if (ignoreCase && upper(c.codePointAt(0)!) !== c.codePointAt(0)) unsure = 'escaped-letter';
    return charNode(c, ignoreCase);
  };

  /** A branch: items up to `|`, a closing parenthesis or the end. */
  const branch = (): RegexNode => {
    const items: RegexNode[] = [];
    /** Nothing before an operator here but the start or an assertion. */
    let atStart = true;
    for (;;) {
      if (at >= text.length) break;
      const op = operator();
      if (op === '|' || (op === ')' && (depth > 0 || !extended))) break;
      if (op !== null && '*+?{'.includes(op)) {
        const from = at;
        skip(op);
        const last = items.at(-1);
        const anchored = last?.kind === 'assert' && (extended || last.what !== 'line-start');
        if (
          git &&
          ((atStart && (extended || op === '{')) ||
            (!extended && (op === '*' || op === '{') && last?.kind === 'repeat'))
        ) {
          throw new PatternError('Invalid preceding regular expression');
        }
        // `^{` is no interval: read below.
        if (anchored && !(op === '{' && last.what === 'line-start')) {
          throw new NotImplementedError('shell.grep.repeated-anchor', `'${source}'`);
        }
        if (atStart && !extended) {
          items.push(charNode(op, ignoreCase));
          atStart = false;
          continue;
        }
        const bounds =
          op === '{'
            ? interval(atStart || anchored)
            : ([op === '+' ? 1 : 0, op === '?' ? 1 : null] as const);
        if (bounds === null) {
          at = from + 1;
          atStart ||= anchored;
          if (atStart) {
            unsure = 'leading-brace';
            if ('*+?)'.includes(operator() ?? ' ')) {
              throw new NotImplementedError('shell.grep.leading-brace', source);
            }
          }
          // GNU reads on as at the start: `{{}}` is plain, `x{{}}` an error.
          items.push(charNode('{', ignoreCase));
          continue;
        }
        if (atStart && op === '{') {
          throw new NotImplementedError('shell.grep.leading-interval', `'${source}'`);
        }
        if (atStart) warnings.push(`warning: ${op} at start of expression`);
        if (atStart && depth > 0 && operator() === ')') {
          throw new NotImplementedError('shell.grep.leading-operator', source);
        }
        const item = items.pop() ?? EMPTY;
        items.push({
          kind: 'repeat',
          item,
          min: bounds[0],
          max: bounds[1] ?? Number.POSITIVE_INFINITY,
        });
        continue;
      }
      if (op === '(') {
        skip(op);
        depth++;
        const group = alternation();
        if (operator() !== ')') throw new PatternError('Unmatched ( or \\(');
        skip(')');
        depth--;
        groups++;
        items.push(git && group.kind === 'repeat' ? { kind: 'cat', items: [group] } : group);
        atStart = false;
        continue;
      }
      const c = text[at++]!;
      if (c === '^' && (extended || (atStart && items.length === 0))) {
        items.push({ kind: 'assert', what: 'line-start' });
        continue;
      }
      if (c === '$') {
        const next = operator();
        if (extended || at >= text.length || next === '|' || next === ')') {
          items.push({ kind: 'assert', what: 'line-end' });
          continue;
        }
      }
      const item: RegexNode =
        c === '\\'
          ? escaped()
          : c === '['
            ? bracket()
            : c === '.'
              ? { kind: 'char', test: (code) => !git || code !== 0 }
              : charNode(c, ignoreCase);
      if (c === '\\' && 'wWsS<>bB'.includes(text[at - 1]!)) classes = true;
      if (extended && c === ')') strayParenthesis = true;
      items.push(item);
      if (item.kind !== 'assert') atStart = false;
    }
    return items.length === 1 ? items[0]! : { kind: 'cat', items };
  };

  const alternation = (): RegexNode => {
    const items = [branch()];
    while (operator() === '|') {
      skip('|');
      items.push(branch());
    }
    return items.length === 1 ? items[0]! : { kind: 'alt', items };
  };

  const node = alternation();
  if (at < text.length) throw new PatternError(git ? 'Unmatched ( or \\(' : 'Unmatched ) or \\)');
  return { node, warnings, unsure, classes, strayParenthesis };
}
