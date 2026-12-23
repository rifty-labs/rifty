/**
 * `echo [-n] [-e] [-E] ARGS...` — print args joined by single spaces.
 *
 * As bash: the leading run of words made of `-` and n/e/E only sets options and is
 * consumed; the first other word ends it, a dashed one too (`echo ---`, `echo hi -n`
 * print as typed). Exit code is always 0.
 */

import type { ShellCommand } from '../types.ts';

/** GNU `echo -e` backslash escapes we support. `\0NNN` octal is NOT supported. */
function interpretEscapes(s: string): string {
  let r = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\' || i + 1 >= s.length) {
      r += s[i];
      continue;
    }
    const c = s[++i];
    switch (c) {
      case 'n':
        r += '\n';
        break;
      case 't':
        r += '\t';
        break;
      case 'r':
        r += '\r';
        break;
      case '\\':
        r += '\\';
        break;
      case '0':
        r += '\0';
        break;
      default:
        // Unknown escape: GNU echo prints the backslash + char literally.
        r += `\\${c}`;
    }
  }
  return r;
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

  const operands = args.slice(i);
  const body = (escapes ? operands.map(interpretEscapes) : operands).join(' ');
  ctx.stdout.write(trailingNewline ? `${body}\n` : body);
  return 0;
};
