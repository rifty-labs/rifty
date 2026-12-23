/** Shell patterns over whole texts: `case` arms and `${x#…}`, `${x%…}`, `${x/…}`, `${x^…}`. */
import { type PatternOptions, patternSource } from './commands/_glob.ts';

export interface Matching {
  /** dash's: `?` is one byte of a UTF-8 character. */
  readonly dash: boolean;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const latin1 = new TextDecoder('latin1');

/** One UTF-16 unit for each UTF-8 byte: windows-1252 moves 0x80–0x9f, both sides alike. */
const toBytes = (text: string): string => latin1.decode(encoder.encode(text));
const fromBytes = (length: number, text: string): [string, string] => {
  const bytes = encoder.encode(text);
  return [decoder.decode(bytes.subarray(0, length)), decoder.decode(bytes.subarray(length))];
};

const source = (pattern: string, { dash }: Matching, how: Partial<PatternOptions> = {}): string =>
  patternSource(dash ? toBytes(pattern) : pattern, { path: false, dash, bash: !dash, ...how });

export function matches(text: string, pattern: string, how: Matching): boolean {
  return new RegExp(`^${source(pattern, how)}$`, 'u').test(how.dash ? toBytes(text) : text);
}

/** `text` without its shortest or longest start (`#`) or end (`%`) that matches. */
export function trim(
  text: string,
  pattern: string,
  side: '#' | '%',
  longest: boolean,
  how: Matching,
): string {
  const body = source(pattern, how, { lazy: !longest });
  const scanned = how.dash ? toBytes(text) : text;
  const found =
    side === '#'
      ? new RegExp(`^(${body})`, 'u').exec(scanned)
      : new RegExp(`^([^]*${longest ? '?' : ''})(?:${body})$`, 'u').exec(scanned);
  if (!found) return text;
  const cut = found[1]!.length;
  const [before, after] = how.dash ? fromBytes(cut, text) : [text.slice(0, cut), text.slice(cut)];
  return side === '#' ? after : before;
}

/** bash's `${x/pattern/…}`: `where` is `/` for every match, `#` or `%` at an end only. */
export function replace(
  text: string,
  pattern: string,
  where: '' | '/' | '#' | '%',
  by: (match: string) => string,
): string {
  if (where === '%') {
    const start = new RegExp(`^([^]*?)(?:${source(pattern, { dash: false })})$`, 'u').exec(text);
    if (!start) return text;
    const from = start[1]!.length;
    return text.slice(0, from) + by(text.slice(from));
  }
  if (pattern === '' && where !== '#') return text;
  const body = source(pattern, { dash: false }, { search: true });
  let out = '';
  let from = 0;
  for (const found of text.matchAll(new RegExp(where === '#' ? `^${body}` : body, 'gu'))) {
    if (found.groups?.none !== undefined) break;
    const [match] = found;
    // An empty match counts in an empty text only.
    if (match === '' && text !== '' && where !== '#') continue;
    out += text.slice(from, found.index) + by(match);
    from = found.index + match.length;
    if (where !== '/') break;
  }
  return out + text.slice(from);
}
