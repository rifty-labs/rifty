/**
 * `tail` — print the last part of each FILE, as GNU coreutils 9.7: `-n [+]N` / `-c [+]N`
 * (lines / bytes; `+N`: from the Nth on), `-q`, `-v`, long names, and the old count form
 * `-NUM[bcl]` / `+NUM[bcl]` as the first word before at most one FILE. Following
 * (`-f`, `-5f`, `-F`, `--retry`, `--pid`, `-s`), `-z`, `--help`, `--version` are refused by name.
 */

import { NotImplementedError } from '@riftydev/io';
import type { ShellCommand } from '../types.ts';
import { lineStarts, parseCount, printParts } from './_file-parts.ts';
import { type OptionTable, getopt } from './_getopt.ts';

const OPTIONS: OptionTable = {
  short: 'c:n:fFqs:vz0123456789',
  long: {
    bytes: 'c:',
    debug: '--debug',
    follow: '-f::',
    lines: 'n:',
    'max-unchanged-stats': '--max-unchanged-stats:',
    pid: '--pid:',
    quiet: 'q',
    retry: '--retry',
    silent: 'q',
    'sleep-interval': 's:',
    verbose: 'v',
    'zero-terminated': 'z',
    help: '--help',
    version: '--version',
  },
};

interface Opts {
  unit: 'lines' | 'bytes';
  count: number;
  /** From the `count`th on (`+N`). */
  from: boolean;
  headers: boolean | undefined;
  files: string[];
}

function refuse(option: string): never {
  const why = option === '-f' ? 'following a file is not implemented' : undefined;
  throw new NotImplementedError(`shell.tail.${option}`, why);
}

/** coreutils `parse_obsolete_option`: whether the first word is the old count form. */
function readOldForm(args: readonly string[], opts: Opts): boolean {
  const [word = '', next = ''] = args;
  const lone = args.length === 1 || (args.length === 2 && !/^-./s.test(next));
  if (!lone && !(next === '--' && args.length <= 3)) return false;
  const m = /^([-+])(\d*)([bcl]?)(f?)$/.exec(word);
  if (m === null || word === '-' || word === '-c') return false;
  const [, sign, digits, letter, follow] = m;
  if (follow) refuse('-f');
  opts.from = sign === '+';
  opts.unit = letter === 'b' || letter === 'c' ? 'bytes' : 'lines';
  opts.count = Number(digits || 10) * (letter === 'b' ? 512 : 1);
  return true;
}

function parse(args: readonly string[]): Opts | string {
  const opts: Opts = { unit: 'lines', count: 10, from: false, headers: undefined, files: [] };
  const rest = readOldForm(args, opts) ? args.slice(1) : args;
  for (const option of getopt('tail', rest, OPTIONS, opts.files)) {
    if (option.error !== undefined) return option.error;
    const { name, value } = option;
    if (name === 'q' || name === 'v') opts.headers = name === 'v';
    else if (name === 'n' || name === 'c') {
      opts.unit = name === 'n' ? 'lines' : 'bytes';
      // GNU keeps `+` once seen: `-n +5 -n 3` starts at line 3.
      if (value.startsWith('+')) opts.from = true;
      const digits = value.startsWith('-') ? value.slice(1) : value;
      const count = parseCount(digits);
      if (count === null) return `tail: invalid number of ${opts.unit}: '${digits}'`;
      opts.count = count;
    } else if (/\d/.test(name)) return `tail: option used in invalid context -- ${name}`;
    else refuse(name.startsWith('-') ? name : `-${name}`);
  }
  return opts;
}

export const tail: ShellCommand = async (args, ctx) => {
  const opts = parse(args);
  if (typeof opts === 'string') {
    ctx.stderr.write(`${opts}\n`);
    return 1;
  }
  const { unit, count, from } = opts;
  if (count === 0 && !from) return 0; // GNU opens no file
  const part = (data: Uint8Array): Uint8Array => {
    const starts = unit === 'lines' ? lineStarts(data) : null;
    const total = starts?.length ?? data.length;
    const begin = from ? Math.max(0, count - 1) : Math.max(0, total - count);
    return data.subarray(starts ? (starts[begin] ?? data.length) : begin);
  };
  return printParts('tail', opts.files, opts.headers, part, ctx);
};
