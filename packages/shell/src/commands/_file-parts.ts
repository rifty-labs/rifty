/** What `head` and `tail` share: the count operand, line starts, and printing a part of each FILE. */

import { VfsError } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { commandFileSystem, readAllStdin, readPath, strerror } from './_shared.ts';

const NL = 0x0a;
const POWERS = 'KMGTPEZYRQ';

/** coreutils `xnumtoumax`: decimal with a multiplier (`5k`, `1MB`, `K`, `2b` = 1024); `null` = invalid. */
export function parseCount(text: string): number | null {
  const m = /^(?:[ \t\n\v\f\r]*\+?(\d+))?(?:(b)|([kKmMGTPEZYRQ])(iB|[BD])?)?$/.exec(text);
  if (m === null || text === '') return null;
  const [, digits = '1', block, power, base] = m;
  if (block) return Number(digits) * 512;
  if (!power) return Number(digits);
  const unit = base === 'B' || base === 'D' ? 1000 : 1024;
  return Number(digits) * unit ** (POWERS.indexOf(power.toUpperCase()) + 1);
}

/**
 * Where each line begins; an unterminated last line is one, the end after a final newline is not.
 * `last`: the index of the last start wanted, the search ends there.
 */
export function lineStarts(data: Uint8Array, last = Number.POSITIVE_INFINITY): number[] {
  const starts = data.length === 0 ? [] : [0];
  let i = data.indexOf(NL);
  for (; starts.length <= last && i !== -1 && i + 1 < data.length; i = data.indexOf(NL, i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

/** Prints `part` of each file (none = stdin) under GNU's `==> NAME <==` lines; the exit status. */
export async function printParts(
  cmd: 'head' | 'tail',
  names: readonly string[],
  /** `-q` / `-v`; unset: more than one FILE. */
  headers: boolean | undefined,
  part: (data: Uint8Array) => Uint8Array,
  ctx: CommandContext,
): Promise<number> {
  const files = names.length > 0 ? names : ['-'];
  const fs = commandFileSystem(ctx);
  let status = 0;
  let separator = '';
  let stdinBytes: Uint8Array | undefined; // drained once, shared by every `-`
  const fail = (message: string): void => {
    ctx.stderr.write(`${cmd}: ${message}\n`);
    status = 1;
  };
  for (const file of files) {
    let data: Uint8Array | null;
    if (file === '-') {
      if (!ctx.stdin) {
        fail('reading from standard input is not implemented; use a file');
        continue;
      }
      stdinBytes ??= await readAllStdin(ctx);
      data = stdinBytes;
    } else {
      try {
        data = fs.readFileBytesSync(readPath(ctx.cwd, file));
      } catch (e) {
        if (!(e instanceof VfsError)) throw e;
        if (e.code !== 'EISDIR') {
          fail(`cannot open '${file}' for reading: ${strerror(e)}`);
          continue;
        }
        data = null; // a directory opens (its header prints); the read fails
      }
    }
    if (headers ?? files.length > 1) {
      ctx.stdout.write(`${separator}==> ${file === '-' ? 'standard input' : file} <==\n`);
      separator = '\n';
    }
    if (data === null) fail(`error reading '${file}': Is a directory`);
    else ctx.stdout.write(part(data));
  }
  return status;
}
