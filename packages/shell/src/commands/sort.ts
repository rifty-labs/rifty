import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import { compare, options, records, turns } from './_records.ts';
import { commandFileSystem, readPath, strerror } from './_shared.ts';

// Include the refused names: GNU accepts unambiguous prefixes.
const OPTIONS = {
  short: 'bcCdfghik:mMno:rRsS:t:T:uVy:z',
  long: {
    'ignore-leading-blanks': 'b',
    check: 'c::',
    'compress-program': '--compress-program:',
    debug: '--debug',
    'dictionary-order': 'd',
    'ignore-case': 'f',
    'files0-from': '--files0-from:',
    'general-numeric-sort': 'g',
    'ignore-nonprinting': 'i',
    key: 'k:',
    merge: 'm',
    'month-sort': 'M',
    'numeric-sort': 'n',
    'human-numeric-sort': 'h',
    'version-sort': 'V',
    'random-sort': 'R',
    'random-source': '--random-source:',
    sort: '--sort:',
    output: 'o:',
    reverse: 'r',
    stable: 's',
    'batch-size': '--batch-size:',
    'buffer-size': 'S:',
    'field-separator': 't:',
    'temporary-directory': 'T:',
    unique: 'u',
    'zero-terminated': 'z',
    parallel: '--parallel:',
    help: '--help',
    version: '--version',
  },
};

const digit = (c: number) => c >= 48 && c <= 57;

// -n reads a decimal prefix: no leading + or exponent. Keep every significant digit.
function decimal(bytes: Uint8Array) {
  let i = 0;
  while (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10) i++;
  const negative = bytes[i] === 45;
  if (negative) i++;
  while (bytes[i] === 48) i++;
  const begin = i;
  while (digit(bytes[i]!)) i++;
  const whole = bytes.subarray(begin, i);
  if (bytes[i] === 46) i++;
  const point = i;
  while (digit(bytes[i]!)) i++;
  while (i > point && bytes[i - 1] === 48) i--;
  const fraction = bytes.subarray(point, i);
  return { sign: whole.length || fraction.length ? (negative ? -1 : 1) : 0, whole, fraction };
}

type Decimal = ReturnType<typeof decimal>;
function numeric(a: Decimal, b: Decimal) {
  return (
    a.sign - b.sign ||
    a.sign *
      (a.whole.length - b.whole.length ||
        compare(a.whole, b.whole) ||
        compare(a.fraction, b.fraction))
  );
}

export const sort: ShellCommand = async (args, ctx) => {
  const fail = (message: string) => {
    ctx.stderr.write(`${message}\n`);
    return 2;
  };
  const opts = options('sort', args, OPTIONS, 'rnusz', ctx);
  if (typeof opts === 'string') return fail(opts);
  const { files, flags, separator } = opts;
  if (!files.length) files.push('-');
  const fs = commandFileSystem(ctx);
  // GNU checks access to every operand before reading stdin or reporting a directory read.
  const sources = [];
  let directory: string | undefined;
  for (const name of files) {
    if (name === '-') {
      sources.push(ctx.stdin);
      continue;
    }
    try {
      sources.push(fs.readFileBytesSync(readPath(ctx.cwd, name)));
    } catch (e) {
      if (!(e instanceof VfsError)) throw e;
      if (e.code !== 'EISDIR')
        return fail(`sort: cannot read: ${opts.quote(name)}: ${strerror(e)}`);
      directory ??= name;
    }
  }
  if (directory !== undefined)
    return fail(`sort: read failed: ${opts.quote(directory)}: Is a directory`);
  const turn = turns(ctx.signal);
  const lines = [];
  for (const source of sources) {
    if (!source) throw new NotImplementedError('shell.sort.stdin');
    for await (const bytes of records(source, separator, turn)) {
      lines.push({ bytes, key: flags.has('n') ? decimal(bytes) : null });
    }
  }
  const unique = flags.has('u');
  const stable = unique || flags.has('s');
  const direction = flags.has('r') ? -1 : 1;
  type Line = (typeof lines)[number];
  const order = (a: Line, b: Line) => {
    if (a.key && b.key) {
      const diff = numeric(a.key, b.key);
      if (diff || stable) return direction * diff;
    }
    return direction * compare(a.bytes, b.bytes);
  };
  lines.sort(order);
  let last: Line | undefined;
  for (const line of lines) {
    await turn();
    if (unique && last && !order(last, line)) continue;
    ctx.stdout.write(line.bytes);
    ctx.stdout.write(separator);
    last = line;
  }
  return 0;
};
