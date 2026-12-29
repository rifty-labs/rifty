/** Bash $'…' is one quoted word part. Octal and hex escapes supply bytes, not code points. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';

const escaped = new Map([
  ['a', '\x07'],
  ['b', '\b'],
  ['e', '\x1b'],
  ['E', '\x1b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['v', '\v'],
  ['\\', '\\'],
  ["'", "'"],
  ['"', '"'],
  ['?', '?'],
]);

export function ansiQuote(source: string, at: number, utf8: boolean) {
  let text = '';
  let i = at + 1;
  let ended = false;
  let bytes: number[] = [];
  const flush = () => {
    if (!bytes.length) return;
    try {
      text += new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        new Uint8Array(bytes),
      );
    } catch {
      throw new NotImplementedError('shell.ansi-c-quoting', 'non-UTF-8 byte sequence');
    }
    bytes = [];
  };
  while (i < source.length) {
    const c = source[i++]!;
    if (c === "'") {
      flush();
      return { text, end: i };
    }
    if (c !== '\\') {
      if (!ended) {
        flush();
        text += c;
      }
      continue;
    }
    const code = source[i++];
    if (!code) break;
    if (ended) continue;
    const octal = /[0-7]/u.test(code);
    if (octal || code === 'x' || code === 'u' || code === 'U') {
      const width = octal ? 3 : code === 'x' ? 2 : code === 'u' ? 4 : 8;
      const from = octal ? i - 1 : i;
      const digit = octal ? /[0-7]/u : /[\da-f]/iu;
      while (i < from + width && digit.test(source[i] ?? '')) i++;
      if (from < i) {
        const n = Number.parseInt(source.slice(from, i), octal ? 8 : 16);
        if (octal || code === 'x') {
          if ((n & 255) === 0) ended = true;
          else bytes.push(n & 255);
        } else {
          flush();
          if (n === 0) ended = true;
          else if (!utf8 && n > 127)
            text +=
              (n > 65535 ? '\\U' : '\\u') +
              n
                .toString(16)
                .toUpperCase()
                .padStart(n > 65535 ? 8 : 4, '0');
          else if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff))
            throw new NotImplementedError('shell.ansi-c-quoting', 'invalid Unicode scalar');
          else text += String.fromCodePoint(n);
        }
        continue;
      }
    }
    flush();
    if (code === 'c' && source[i] && source[i] !== "'") {
      const control = source[i++]!;
      if (control === '\\' && source[i] === '\\') i++;
      const value = control === '?' ? 127 : control.charCodeAt(0) & 31;
      if (!value) ended = true;
      else text += String.fromCharCode(value);
    } else text += escaped.get(code) ?? `\\${code}`;
  }
  return undefined;
}
