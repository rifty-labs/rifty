import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError } from '@riftydev/vfs/internal';
import type { ShellCommand, StdinReader } from '../types.ts';
import { tryHelp } from './_getopt.ts';
import { compare, options, records, turns } from './_records.ts';
import { commandFileSystem, readPath, strerror } from './_shared.ts';

const OPTIONS = {
  short: 'cdDf:is:uw:z0123456789',
  long: {
    count: 'c',
    repeated: 'd',
    'all-repeated': 'D::',
    group: '--group::',
    'ignore-case': 'i',
    unique: 'u',
    'skip-fields': 'f:',
    'skip-chars': 's:',
    'check-chars': 'w:',
    'zero-terminated': 'z',
    help: '--help',
    version: '--version',
  },
};

export const uniq: ShellCommand = async (args, ctx) => {
  const fail = (message: string) => {
    ctx.stderr.write(`${message}\n`);
    return 1;
  };
  const opts = options('uniq', args, OPTIONS, 'cduz', ctx);
  if (typeof opts === 'string') return fail(opts);
  const { files, flags, separator } = opts;
  const [name = '-', output = '-', extra] = files;
  if (extra !== undefined) {
    const utf8 = /utf-?8/i.test(ctx.env.LC_ALL || ctx.env.LC_MESSAGES || ctx.env.LANG || '');
    const quoted = utf8 ? `‘${extra}’` : `'${extra}'`;
    return fail(`uniq: extra operand ${quoted}\n${tryHelp('uniq')}`);
  }
  if (output !== '-') throw new NotImplementedError('shell.uniq.output');
  let input: Uint8Array | StdinReader | undefined = ctx.stdin;
  if (name !== '-') {
    try {
      input = commandFileSystem(ctx).readFileBytesSync(readPath(ctx.cwd, name));
    } catch (e) {
      if (!(e instanceof VfsError)) throw e;
      if (e.code === 'EISDIR')
        return fail(`uniq: error reading ${opts.quote(name, true)}: ${strerror(e)}`);
      return fail(`uniq: ${opts.quote(name)}: ${strerror(e)}`);
    }
  }
  if (!input) throw new NotImplementedError('shell.uniq.stdin');
  let previous: Uint8Array | undefined;
  let count = 0;
  const immediate = !flags.has('c') && !flags.has('u') && !flags.has('d');
  const turn = turns(ctx.signal);
  const print = async () => {
    await turn();
    if (!previous || flags.has(count === 1 ? 'd' : 'u')) return;
    if (flags.has('c')) ctx.stdout.write(`${String(count).padStart(7)} `);
    ctx.stdout.write(previous);
    ctx.stdout.write(separator);
  };
  for await (const line of records(input, separator, turn)) {
    if (previous && !compare(previous, line)) {
      count++;
      continue;
    }
    if (!immediate) await print();
    previous = line;
    count = 1;
    if (immediate) await print();
  }
  if (!immediate) await print();
  return 0;
};
