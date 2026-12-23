/**
 * bash brace expansion: `{a,b}`, `{1..5}`, before every other expansion. Syntactic: what is quoted
 * or expanded later is one opaque item. Follows bash's own scan (braces.c), malformed braces included.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Part, Word } from './script-syntax.ts';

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

/** The index of `wanted` outside nested braces, or -1. A `}` closes only a list or a range. */
function find(items: readonly Item[], from: number, wanted: '{' | '}' | ','): number {
  let level = 0;
  let separated = wanted !== '}';
  for (let i = from; i < items.length; i++) {
    const c = items[i];
    if (c === wanted && level === 0 && separated) {
      const empty = c === '{' && i === 0 && (items.length === 1 || items[1] === '}');
      if (!empty) return i;
    } else if (c === '{') level++;
    else if (c === '}' && level) level--;
    else if (
      level === 0 &&
      (c === ',' || (c === '.' && items[i + 1] === '.' && items[i + 2] !== '}'))
    )
      separated = true;
  }
  return -1;
}

function expand(items: readonly Item[]): Item[][] {
  let open = find(items, 0, '{');
  let close = -1;
  while (open >= 0) {
    close = find(items, open + 1, '}');
    if (close >= 0) break;
    open = find(items, open + 1, '{');
  }
  if (open < 0) return [[...items]];
  const inner = items.slice(open + 1, close);
  const middle = find(inner, 0, ',') >= 0 ? alternatives(inner) : sequence(inner);
  // Neither: the brace is text, what follows it may still expand.
  const head = items.slice(0, middle ? open : open + 1);
  const tails = expand(items.slice(middle ? close + 1 : open + 1));
  return (middle ?? [[]]).flatMap((each) => tails.map((tail) => [...head, ...each, ...tail]));
}

function alternatives(items: readonly Item[]): Item[][] {
  const out: Item[][] = [];
  let from = 0;
  for (;;) {
    const comma = find(items, from, ',');
    for (const each of expand(items.slice(from, comma < 0 ? undefined : comma))) out.push(each);
    if (comma < 0) return out;
    from = comma + 1;
  }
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
