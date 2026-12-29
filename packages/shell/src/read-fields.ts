/** `read`: one record of its input, cut into its variables. */
import type { LineReader } from './fds.ts';
import type { StdinReader } from './types.ts';

/** `quoted`: a backslash before it, never a separator. */
export interface ReadChar {
  readonly char: string;
  readonly quoted: boolean;
}

/** Up to the delimiter and no byte further: the next reader takes the rest. `ended`: none came. */
export async function readRecord(
  reader: (StdinReader & Partial<LineReader>) | undefined,
  delimiter: number,
  raw: boolean,
  signal: AbortSignal,
): Promise<{ readonly text: readonly ReadChar[]; readonly ended: boolean }> {
  const bytes: number[] = [];
  let ended = false;
  for (;;) {
    let got: Uint8Array | null | undefined = reader?.until?.(delimiter);
    if (got === undefined) got = (await reader?.read(signal, 1)) ?? null;
    if (got === null) {
      ended = true;
      break;
    }
    for (const byte of got) bytes.push(byte);
    if (bytes.at(-1) !== delimiter) continue;
    // An escaped delimiter does not end the record.
    let slashes = 0;
    while (!raw && bytes[bytes.length - 2 - slashes] === 0x5c) slashes++;
    if (slashes % 2 === 1) continue;
    bytes.pop();
    break;
  }
  const source = new TextDecoder('utf-8', { ignoreBOM: true })
    .decode(new Uint8Array(bytes))
    .replaceAll('\0', '');
  const text: ReadChar[] = [];
  let quoted = false;
  for (const char of source) {
    if (!raw && !quoted && char === '\\') quoted = true;
    else {
      if (!quoted || char !== '\n') text.push({ char, quoted });
      quoted = false;
    }
  }
  return { text, ended };
}

/** `count` fields: each but the last ends at a separator, the last takes the rest. */
export function readFields(
  text: readonly ReadChar[],
  count: number | undefined,
  ifs: string,
): string[] {
  const separates = (at: number): boolean =>
    at < text.length && !text[at]!.quoted && ifs.includes(text[at]!.char);
  const blank = (at: number): boolean => separates(at) && ' \t\n'.includes(text[at]!.char);
  let at = 0;
  const blanks = (): void => {
    while (blank(at)) at++;
  };
  /** A field and its separator: blanks, at most one other, blanks. */
  const field = (): readonly ReadChar[] => {
    const from = at;
    while (at < text.length && !separates(at)) at++;
    const own = text.slice(from, at);
    blanks();
    if (separates(at)) at++;
    blanks();
    return own;
  };
  blanks();
  const fields: (readonly ReadChar[])[] = [];
  if (count === undefined) {
    while (at < text.length) fields.push(field());
    return fields.map((chars) => chars.map(({ char }) => char).join(''));
  }
  while (fields.length < count - 1) fields.push(field());
  const from = at;
  let last = field();
  if (at < text.length) {
    let end = text.length;
    while (blank(end - 1)) end--;
    last = text.slice(from, end);
  }
  return [...fields, last].map((chars) => chars.map(({ char }) => char).join(''));
}
