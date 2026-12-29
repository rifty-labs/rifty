import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import { records, turns } from './_records.ts';
import { commandFileSystem, enc, readPath, strerror } from './_shared.ts';
import { parse } from './_small.ts';

export const cut: ShellCommand = async (args, ctx) => {
  const opts = parse('cut', args, 'd:f:c:s', ctx, {
    delimiter: 'd:',
    fields: 'f:',
    characters: 'c:',
    'only-delimited': 's',
  });
  if (!opts) return 1;
  const { flags, operands, fail, quote } = opts;
  const usage = (message: string) => fail(message, true);
  if (opts.options.filter((k) => k === 'c' || k === 'f').length > 1)
    return usage('only one list may be specified');
  const fields = flags.has('f');
  const list = flags.get('f') ?? flags.get('c');
  const delim = enc.encode(flags.get('d') ?? '\t');
  if (delim.length > 1) return usage('the delimiter must be a single character');
  const sep = delim[0] ?? 0;
  if (list === undefined) return usage('you must specify a list of bytes, characters, or fields');
  if (!fields && flags.has('d'))
    return usage('an input delimiter may be specified only when operating on fields');
  if (!fields && flags.has('s'))
    return usage('suppressing non-delimited lines makes sense\n\tonly when operating on fields');
  if (fields && sep === 10) throw new NotImplementedError('shell.cut.newline-delimiter');
  const ranges: [number, number][] = [];
  let offset = 0;
  for (const part of list.split(/[, \t]/)) {
    if (part === '-') return usage('invalid range with no endpoint: -');
    const valid = /^\d*(?:-\d*)?/.exec(part)![0];
    if (valid !== part) {
      if (part[valid.length] === '-')
        return usage(fields ? 'invalid field range' : 'invalid byte or character range');
      return usage(
        `invalid ${fields ? 'field value ' : 'byte/character position '}${quote(list.slice(offset + valid.length))}`,
      );
    }
    offset += part.length + 1;
    const [first, last] = part.split('-');
    for (const raw of [first, last]) {
      if (!raw || raw.length < 20) continue;
      const number = raw.replace(/^0+/, '');
      if (number.length > 20 || (number.length === 20 && number >= '18446744073709551615'))
        return usage(
          `${fields ? 'field number' : 'byte/character offset'} ${quote(raw)} is too large`,
        );
    }
    const low = part === '' ? 0 : Number(first || 1);
    const high = last === undefined ? low : Number(last || Number.POSITIVE_INFINITY);
    if (!low) return usage(`${fields ? 'fields' : 'byte/character positions'} are numbered from 1`);
    if (high < low) return usage('invalid decreasing range');
    ranges.push([low, high]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  if (!ctx.stdin && (!operands.length || operands.includes('-')))
    throw new NotImplementedError('shell.cut.stdin');
  const turn = turns(ctx.signal);
  let status = 0;
  for (const name of operands.length ? operands : ['-']) {
    try {
      const data =
        name === '-'
          ? ctx.stdin!
          : commandFileSystem(ctx).readFileBytesSync(readPath(ctx.cwd, name));
      for await (const line of records(data, '\n', turn)) {
        if (fields && !line.includes(sep)) {
          if (flags.has('s')) continue;
          ctx.stdout.write(line);
        } else {
          let index = 0;
          let printed = false;
          const selected = (position: number) => {
            while (ranges[index] && ranges[index]![1] < position) index++;
            return index < ranges.length && position >= ranges[index]![0];
          };
          if (fields) {
            let start = 0;
            let field = 1;
            while (start <= line.length) {
              const end = line.indexOf(sep, start);
              if (selected(field++)) {
                if (printed) ctx.stdout.write(Uint8Array.of(sep));
                ctx.stdout.write(line.subarray(start, end < 0 ? line.length : end));
                printed = true;
              }
              if (end < 0) break;
              start = end + 1;
            }
          } else {
            let start = 0;
            for (const [low, high] of ranges) {
              start = Math.max(start, low - 1);
              if (start < high && start < line.length) ctx.stdout.write(line.subarray(start, high));
              start = Math.max(start, high);
            }
          }
        }
        ctx.stdout.write('\n');
      }
    } catch (e) {
      if (!(e instanceof VfsError)) throw e;
      status = fail(`${quote(name, false)}: ${strerror(e)}`);
    }
  }
  return status;
};
