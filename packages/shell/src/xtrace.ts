/** `set -x`: what bash 5 and dash 0.5.12 print of a command before it runs (measured). */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Expansion, Reading } from './expansion.ts';
import { writerOf } from './fds.ts';
import { parsePrompt } from './script-syntax.ts';
import type { Dialect } from './script-tree.ts';

const ESCAPES = new Map([
  ...[...'abtnvfr'].map((letter, i) => ['\x07\b\t\n\v\f\r'[i]!, `\\${letter}`] as const),
  ['\x1b', '\\E'],
  ['\\', '\\\\'],
  ["'", "\\'"],
]);
const encoder = new TextEncoder();
const octal = (char: string): string =>
  Array.from(encoder.encode(char), (byte) => `\\${byte.toString(8).padStart(3, '0')}`).join('');

/** One word: as it is, or quoted so that a shell reads it back. */
export function quoteWord(word: string): string {
  if (word === '') return "''";
  if (word === "'") return "\\'";
  if (/\p{Cc}/u.test(word))
    return `$'${word.replace(/[\p{Cc}\\']/gu, (char) => ESCAPES.get(char) ?? octal(char))}'`;
  const plain = !/[ '"\\|&;()<>!{}*[\]?^$`]|^[~#]|[=:]~/u.test(word);
  return plain ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

export const quoteAssignment = (name: string, value: string): string =>
  `${name}=${value === '' ? '' : quoteWord(value)}`;

export class Xtrace {
  private readonly bash: boolean;
  constructor(
    private readonly dialect: Dialect,
    private readonly expansion: Expansion,
  ) {
    this.bash = dialect === 'bash';
  }

  /** `set -x`: `text` after `PS4`. */
  async line(text: string, from: Reading): Promise<void> {
    const { state, fds } = from;
    if (!state.xtrace) return;
    const [first = '', ...rest] = await this.prompt(state.vars.get('PS4') ?? '', from);
    const start = this.bash ? first.repeat(state.level) : first;
    writerOf(fds, 2).write(`${start}${rest.join('')}${text}\n`);
  }

  /** Expanded in the shell itself: `$((i += 1))` counts. */
  private async prompt(text: string, { state, fds, at }: Reading): Promise<string> {
    if (!/[$`\\]/u.test(text)) return text;
    // bash reads them as a prompt's.
    const escapes = this.bash ? [...text.matchAll(/\\(.)/gsu)] : [];
    const escape = escapes.find(([, char]) => /[aAdDehHjlnrstTuvVwW@!#[\]0-7]/u.test(char!));
    if (escape)
      throw new NotImplementedError(
        'shell.prompt-escape',
        `PS4 \`${escape[0]}\`: a prompt's escapes are not supported yet — write $PWD or $(date +%T)`,
      );
    const { exit, nounset } = state;
    Object.assign(state, { xtrace: false, nounset: false });
    try {
      return await this.expansion.text(parsePrompt(text, this.dialect), { state, fds, at });
    } finally {
      Object.assign(state, { xtrace: true, nounset, exit });
    }
  }

  /** dash prints the words as they are; bash so that they read back, assignments before them. */
  async command(
    fields: readonly string[],
    assignments: readonly (readonly [string, string])[],
    from: Reading,
  ): Promise<void> {
    if (!this.bash) {
      const assigned = assignments.map(([name, value]) => `${name}=${value}`);
      return this.line([...assigned, ...fields].join(' '), from);
    }
    if (fields.length === 0) return;
    await this.line(fields.map(quoteWord).join(' '), from);
    if (fields[0] !== 'export' || from.state.functions.has('export')) return;
    for (const field of fields) {
      const [, name, value] = /^([a-zA-Z_]\w*\+?)=(.*)$/su.exec(field) ?? [];
      if (name !== undefined) await this.line(quoteAssignment(name, value!), from);
    }
  }
}
