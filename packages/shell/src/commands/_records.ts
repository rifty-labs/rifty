/** sort and uniq: byte records in C and C.UTF-8. The separator is never part of a key. */
import { dateNow, setTimeout } from '@riftydev/io/internal';
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { CommandContext, StdinReader } from '../types.ts';
import { type OptionTable, getopt } from './_getopt.ts';
import { quoteName } from './_shell-escape.ts';

export function options(
  cmd: 'sort' | 'uniq',
  args: string[],
  table: OptionTable,
  supported: string,
  { env }: CommandContext,
) {
  const files: string[] = [];
  const flags = new Set<string>();
  const stop = args.indexOf('--');
  for (const word of stop < 0 ? args : args.slice(0, stop)) {
    if ((cmd === 'sort' ? /^\+\d+(?:\.\d+)?[bdfgiMhnRrV]*$/ : /^\+\d+$/).test(word))
      throw new NotImplementedError(`shell.${cmd}.${word}`);
  }
  for (const opt of getopt(cmd, args, table, files)) {
    if (opt.error !== undefined) return opt.error;
    const { name } = opt;
    if (name.length !== 1 || !supported.includes(name)) {
      const word = args[opt.word]!;
      const feature = word.startsWith('--') ? word.split('=')[0] : `-${name}`;
      throw new NotImplementedError(`shell.${cmd}.${feature}`);
    }
    flags.add(name);
  }
  for (const category of ['LC_COLLATE', 'LC_NUMERIC', 'LC_CTYPE']) {
    const locale = env.LC_ALL || env[category];
    if (locale && !/^(?:C(?:\.UTF-?8)?|POSIX)$/i.test(locale))
      throw new NotImplementedError(`shell.${cmd}.locale`, locale);
  }
  if ('POSIXLY_CORRECT' in env) throw new NotImplementedError(`shell.${cmd}.POSIXLY_CORRECT`);
  const utf8 = /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '');
  return {
    files,
    flags,
    quote: (name: string, always = false) =>
      quoteName(name, utf8, always ? 'always' : 'diagnostic'),
    separator: flags.has('z') ? '\0' : '\n',
  };
}

export function compare(a: Uint8Array, b: Uint8Array): number {
  const end = Math.min(a.length, b.length);
  for (let i = 0; i < end; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

/** To await at each read, record and output: every 50 ms lets a signal in; an aborted line ends here. */
export function turns(signal: AbortSignal | undefined): () => Promise<void> | undefined {
  let turned = dateNow();
  const turn = async () => {
    await new Promise<void>((resume) => setTimeout(resume));
    turned = dateNow();
    signal?.throwIfAborted();
  };
  return () => {
    signal?.throwIfAborted();
    return dateNow() - turned > 50 ? turn() : undefined;
  };
}

/** A file is a single chunk. A pipe's is copied: its reader may fill the same buffer again. */
export async function* records(
  input: Uint8Array | StdinReader,
  separator: string,
  turn: ReturnType<typeof turns>,
) {
  const end = separator.charCodeAt(0);
  const pending: number[] = [];
  const file = input instanceof Uint8Array;
  for (;;) {
    await turn();
    const read = file ? input : await input.read();
    if (read === null) break;
    const chunk = file ? read : new Uint8Array(read);
    let start = 0;
    for (let at = chunk.indexOf(end); at !== -1; at = chunk.indexOf(end, start)) {
      await turn();
      if (pending.length) {
        for (let i = start; i < at; i++) pending.push(chunk[i]!);
        yield Uint8Array.from(pending);
        pending.length = 0;
      } else yield chunk.subarray(start, at);
      start = at + 1;
    }
    if (file) {
      if (start < chunk.length) yield chunk.subarray(start);
      return;
    }
    for (let i = start; i < chunk.length; i++) pending.push(chunk[i]!);
  }
  if (pending.length) yield Uint8Array.from(pending);
}
