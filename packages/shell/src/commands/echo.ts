/**
 * `echo [-n] [-e] [-E] ARGS...` — print args joined by single spaces.
 *
 * As bash: the leading run of words made of `-` and n/e/E only sets options and is
 * consumed; the first other word ends it, a dashed one too (`echo ---`, `echo hi -n`
 * print as typed). Exit code is always 0.
 */

import { NotImplementedError } from '@riftydev/io';
import type { ShellCommand } from '../types.ts';
import { encodeText } from './_line-text.ts';

export const ESCAPES: Readonly<Record<string, string>> = {
  ...{ a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' },
  '\\': '\\',
};

/** The character of a byte; one that is no character in `encodeText`'s spelling. */
export const byteChar = (byte: number): string =>
  String.fromCharCode(byte < 0x80 ? byte : 0xdc00 + byte);

const ESCAPE =
  /\\(?:([abeEfnrtv\\])|0([0-7]{0,3})|x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|c[\s\S]*)/gu;

/** bash's `echo -e`; `\c` ends the output, an unknown escape stays as typed. */
function interpretEscapes(text: string): string {
  return text.replace(ESCAPE, (_, letter, octal, hex, short, long) => {
    if (letter !== undefined) return ESCAPES[letter]!;
    if (octal !== undefined) return byteChar(Number.parseInt(octal || '0', 8) & 0xff);
    if (hex !== undefined) return byteChar(Number.parseInt(hex, 16));
    const digits = short ?? long;
    if (digits === undefined) return '';
    const point = Number.parseInt(digits, 16);
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))
      throw new NotImplementedError('shell.echo.-e', 'invalid Unicode scalar');
    return String.fromCodePoint(point);
  });
}

/** A leading word is a flag iff it is `-` followed by 1+ of n/e/E only. */
function isFlagWord(arg: string): boolean {
  return /^-[neE]+$/.test(arg);
}

export const echo: ShellCommand = async (args, ctx) => {
  let trailingNewline = true;
  let escapes = false;
  let i = 0;

  for (; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (!isFlagWord(arg)) break;
    for (const ch of arg.slice(1)) {
      if (ch === 'n') trailingNewline = false;
      else if (ch === 'e') escapes = true;
      else escapes = false; // 'E'
    }
  }

  const text = args.slice(i).join(' ') + (trailingNewline ? '\n' : '');
  ctx.stdout.write(escapes ? encodeText(interpretEscapes(text)) : text);
  return 0;
};
