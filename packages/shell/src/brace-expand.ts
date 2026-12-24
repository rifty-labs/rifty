/**
 * bash brace expansion: `{a,b}`, `{1..5}`, before every other expansion. Syntactic: what is quoted
 * or expanded later is one opaque item. Unmatched braces are text as live bash has them; in a
 * redirect bash reads a few of them otherwise.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Part, Word } from './script-tree.ts';

/** One unquoted character, or a quoted or expanded part. */
type Item = string | Part;
const LIMIT = 1_000_000;

export function expandBraces(word: Word): readonly Word[] {
  if (!word.parts.some((p) => p.kind === 'literal' && !p.quoted && p.text.includes('{')))
    return [word];
  const items = word.parts.flatMap((part): Item[] =>
    part.kind === 'literal' && !part.quoted ? [...part.text] : [part],
  );
  const words = expand(items);
  // What braces made is no assignment, whatever it reads as.
  return words.length === 1 && words[0]!.length === items.length
    ? [word]
    : words.map((each) => ({ ...word, raw: '', parts: parts(each) }));
}

function parts(items: readonly Item[]): Part[] {
  const out: Part[] = [];
  let text = '';
  const end = (): void => {
    const last = out.at(-1);
    // The words are rebuilt as text: `$X{a,b}` is `$Xa $Xb`.
    if (last?.kind === 'parameter' && last.bare && !last.quoted) {
      const more = /^\w*/u.exec(text)![0];
      out[out.length - 1] = { ...last, name: last.name + more };
      text = text.slice(more.length);
    }
    if (text) out.push({ kind: 'literal', text, quoted: false });
    text = '';
  };
  for (const item of items) {
    if (typeof item === 'string') text += item;
    else {
      end();
      out.push(item);
    }
  }
  end();
  return out;
}

/** A stretch of the word, itself a word, and what follows it. */
interface Rest {
  readonly start: number;
  readonly end: number;
  readonly then?: Rest | undefined;
}

interface Group {
  readonly close: number;
  readonly commas: readonly number[];
  /** Its values, or the group as it stands. */
  readonly range?: readonly Item[][];
}

const beginsNumber = (items: readonly Item[], at: number): boolean => {
  const digit = items[at] === '+' || items[at] === '-' ? items[at + 1] : items[at];
  return typeof digit === 'string' && /\d/u.test(digit);
};

/** The group that the `{` at `open` begins; `undefined` when that `{` is text. */
function groupAt(items: readonly Item[], open: number, end: number): Group | undefined {
  const commas: number[] = [];
  let dots = false;
  let depth = 0;
  for (let i = open + 1; i < end; i++) {
    const item = items[i];
    if (item === '{') depth++;
    else if (depth > 0) depth -= item === '}' ? 1 : 0;
    else if (item === ',') commas.push(i);
    else if (item === '.') dots ||= items[i - 1] === '.' && items[i + 1] !== '}';
    else if (item === '}' && commas.length > 0) return { close: i, commas };
    else if (item === '}' && dots) {
      const content = items.slice(open + 1, i);
      const range = sequence(content);
      if (range) return { close: i, commas, range };
      const sides = content.findIndex((each, at) => each === '.' && content[at + 1] === '.');
      if (!beginsNumber(content, 0) || !beginsNumber(content, sides + 2)) return undefined;
      return { close: i, commas, range: [items.slice(open, i + 1)] };
    }
  }
  return undefined;
}

function expand(items: readonly Item[]): Item[][] {
  const words: Item[][] = [];
  // By the place of the `{`: the words that share it share its group too.
  const groups = new Map<number, Group | undefined>();
  // The last one is the next to finish.
  const begun: { word: Item[]; rest: Rest | undefined }[] = [
    { word: [], rest: { start: 0, end: items.length } },
  ];
  for (let next = begun.pop(); next; next = begun.pop()) {
    const { word, rest } = next;
    if (!rest) {
      words.push(word);
      continue;
    }
    const { end, then } = rest;
    let { start } = rest;
    let at = start;
    let group: Group | undefined;
    for (; at < end; at++) {
      const item = items[at]!;
      if (item === '{') {
        const emptyAtStart = at === start && at + 1 < end && items[at + 1] === '}';
        if (!emptyAtStart) {
          if (!groups.has(at)) groups.set(at, groupAt(items, at, end));
          group = groups.get(at);
          if (group) break;
        }
        start = at + 1;
      }
      word.push(item);
    }
    if (!group) {
      begun.push({ word, rest: then });
      continue;
    }
    const { close, commas, range } = group;
    const after = { start: close + 1, end, then };
    const choices = range
      ? range.map((value) => ({ word: [...word, ...value], rest: after }))
      : [at, ...commas].map((before, i) => ({
          word: [...word],
          rest: { start: before + 1, end: commas[i] ?? close, then: after },
        }));
    for (const choice of choices.reverse()) begun.push(choice);
  }
  return words;
}

/** `x..y[..step]` over integers or single letters. */
function sequence(items: readonly Item[]): Item[][] | undefined {
  if (items.some((item) => typeof item !== 'string')) return;
  const match = /^(?:([+-]?\d+)\.\.([+-]?\d+)|([a-zA-Z])\.\.([a-zA-Z]))(?:\.\.([+-]?\d+))?$/u.exec(
    items.join(''),
  );
  if (!match) return;
  const [, a, b, from, to] = match;
  const first = a === undefined ? from!.codePointAt(0)! : Number(a);
  const last = b === undefined ? to!.codePointAt(0)! : Number(b);
  const step = Math.abs(Number(match[5] ?? 1)) || 1;
  if (![first, last, step].every(Number.isSafeInteger)) return;
  const count = Math.floor(Math.abs(last - first) / step) + 1;
  if (count > LIMIT)
    throw new NotImplementedError('shell.brace-expansion', `a range over ${LIMIT} words`);
  const padded = [a, b].some((n) => n !== undefined && /^[+-]?0\d/u.test(n));
  const width = padded ? Math.max(a!.length, b!.length) : 0;
  return Array.from({ length: count }, (_, i) => {
    const n = first + (last < first ? -i : i) * step;
    if (a !== undefined)
      return [...(n < 0 ? '-' : ''), ...String(Math.abs(n)).padStart(width - (n < 0 ? 1 : 0), '0')];
    const c = String.fromCodePoint(n);
    // Between `Z` and `a`: a `\` with nothing to quote is an empty word.
    return [c === '\\' ? { kind: 'literal', text: '', quoted: true } : c];
  });
}
