/**
 * `head` — print the first part of each FILE, as GNU coreutils 9.7: `-n [-]N` / `-c [-]N`
 * (lines / bytes; `-N`: all but the last N), `-q`, `-v`, long names, and the old count form
 * `-NUM[bkm][clqv]` as the first word. `-z`, `--help`, `--version` are refused by name.
 */

import { NotImplementedError } from '@riftydev/io';
import type { ShellCommand } from '../types.ts';
import { lineStarts, parseCount, printParts } from './_file-parts.ts';
import { type OptionTable, getopt, tryHelp } from './_getopt.ts';

const OPTIONS: OptionTable = {
  short: 'c:n:qvz0123456789',
  long: {
    bytes: 'c:',
    lines: 'n:',
    quiet: 'q',
    silent: 'q',
    verbose: 'v',
    'zero-terminated': 'z',
    help: '--help',
    version: '--version',
  },
};

interface Opts {
  unit: 'lines' | 'bytes';
  count: number;
  /** All but the last `count`. */
  allBut: boolean;
  headers: boolean | undefined;
  files: string[];
}

/** GNU's old form: a digit string, then letters. It is read in the first place only. */
function readOldForm(word: string, opts: Opts): string | null {
  const [, digits = '', letters = ''] = /^-(\d+)(.*)$/s.exec(word)!;
  let multiplier = '';
  for (const letter of letters) {
    if (letter === 'q') opts.headers = false;
    else if (letter === 'v') opts.headers = true;
    else if (letter === 'l') opts.unit = 'lines';
    else if (letter === 'z') throw new NotImplementedError('shell.head.-z', 'NUL line delimiter');
    else if ('cbkm'.includes(letter)) {
      opts.unit = 'bytes';
      multiplier = letter === 'c' ? '' : letter;
    } else return `head: invalid trailing option -- ${letter}\n${tryHelp('head')}`;
  }
  opts.count = parseCount(digits + multiplier)!;
  return null;
}

function parse(args: readonly string[]): Opts | string {
  const opts: Opts = { unit: 'lines', count: 10, allBut: false, headers: undefined, files: [] };
  const old = /^-\d/.test(args[0] ?? '');
  const error = old ? readOldForm(args[0]!, opts) : null;
  if (error !== null) return error;
  for (const option of getopt('head', old ? args.slice(1) : args, OPTIONS, opts.files)) {
    if (option.error !== undefined) return option.error;
    const { name, value } = option;
    if (name === 'q' || name === 'v') opts.headers = name === 'v';
    else if (name === 'n' || name === 'c') {
      opts.unit = name === 'n' ? 'lines' : 'bytes';
      opts.allBut = value.startsWith('-');
      const digits = opts.allBut ? value.slice(1) : value;
      const count = parseCount(digits);
      if (count === null) return `head: invalid number of ${opts.unit}: '${digits}'`;
      opts.count = count;
    } else if (/\d/.test(name)) {
      return `head: invalid trailing option -- ${name}\n${tryHelp('head')}`;
    } else {
      throw new NotImplementedError(`shell.head.${name === 'z' ? '-z' : name}`);
    }
  }
  return opts;
}

export const head: ShellCommand = async (args, ctx) => {
  const opts = parse(args);
  if (typeof opts === 'string') {
    ctx.stderr.write(`${opts}\n`);
    return 1;
  }
  const { unit, count, allBut } = opts;
  const part = (data: Uint8Array): Uint8Array => {
    const starts = unit === 'lines' ? lineStarts(data, allBut ? undefined : count) : null;
    const total = starts?.length ?? data.length;
    const end = allBut ? Math.max(0, total - count) : count;
    return data.subarray(0, starts ? starts[end] : end);
  };
  return printParts('head', opts.files, opts.headers, part, ctx);
};
