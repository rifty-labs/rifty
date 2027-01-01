/**
 * `xargs [OPTION]… [COMMAND [INITIAL-ARGS]…]` as GNU findutils 4.10. COMMAND is found as `env` finds
 * one and reads nothing (`/dev/null`), or with `-a` the shell's own input. `-p`, `-o`,
 * `--process-slot-var`, `--show-limits`, `--help` and `--version` are refused by name.
 */

import { NotImplementedError, shellCommandExitCode } from '@riftydev/io';
import { dateNow, setTimeout } from '@riftydev/io/internal';
import { VfsError } from '@riftydev/vfs/internal';
import { quoteName } from '../executable-file.ts';
import { runForegroundSh } from '../foreground-sh.ts';
import { startedDeaf } from '../shell-state.ts';
import type { CommandContext, ShellCommand, ShellCommandResult, StdinReader } from '../types.ts';
import { type OptionTable, getopt, tryHelp } from './_getopt.ts';
import { commandFileSystem, enc, readPath, strerror } from './_shared.ts';
import { shellEscape } from './_shell-escape.ts';
import { Items } from './_xargs-items.ts';
import { CommandLine, XargsLineError, replaced } from './_xargs-line.ts';
import { type EnvPrograms, findProgram } from './env.ts';

const TABLE: OptionTable = {
  short: '0a:d:E:e::I:i::L:l::n:oprs:txP:',
  long: {
    null: '0',
    'arg-file': 'a:',
    delimiter: 'd:',
    eof: 'e::',
    replace: 'i::',
    'max-lines': 'l::',
    'max-args': 'n:',
    'open-tty': 'o',
    interactive: 'p',
    'no-run-if-empty': 'r',
    'max-chars': 's:',
    verbose: 't',
    'show-limits': '--show-limits',
    exit: 'x',
    'max-procs': 'P:',
    'process-slot-var': '--process-slot-var:',
    version: '--version',
    help: '--help',
  },
  leading: true,
};

interface Options {
  file?: string;
  delimiter?: number;
  end?: string;
  /** `-I`. */
  replace?: string;
  /** `-L`. */
  lines: number;
  /** `-n`. */
  count: number;
  /** `-s`. */
  size: number;
  /** `-P`; 0: no limit. */
  procs: number;
  skipEmpty: boolean;
  /** `-x`. */
  strict: boolean;
  trace: boolean;
  command: string[];
}

/** An error that ends xargs, its message printed. */
class Stop {
  constructor(readonly status: number) {}
}

const ESCAPES: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '\\': 92,
};

/** `-d`'s byte, or what is wrong with it. */
function delimiterOf(text: string): number | string {
  const bytes = enc.encode(text);
  if (bytes.length === 1) return bytes[0]!;
  if (!text.startsWith('\\'))
    return `Invalid input delimiter specification ${text}: the delimiter must be either a single character or an escape sequence starting with \\.`;
  const named = ESCAPES[text[1]!];
  if (named !== undefined) return named;
  const [, hex, octal, rest] = /^\\(?:x([\da-f]*)|(?=\d)([0-7]*))(.*)$/isu.exec(text) ?? [];
  const wrong = `Invalid escape sequence ${text} in input delimiter specification`;
  if (rest === undefined) return `${wrong}.`;
  const value = Number.parseInt(hex || octal || '0', hex === undefined ? 8 : 16);
  if (value > 255)
    return `${wrong}; character values must not exceed ${hex === undefined ? '377' : 'ff'}.`;
  return rest === '' ? value : `${wrong}; trailing characters ${rest} not recognised.`;
}

/** Linux's: a quarter of an 8 MB stack, less the environment and POSIX's 2048 spare bytes. */
function mostChars(env: Readonly<Record<string, string>>): number {
  let size = 2 ** 21 - 2048;
  for (const [name, value] of Object.entries(env))
    size -= enc.encode(`${name}=${value}`).length + 1;
  return size;
}
const CHARS = 131_072;
const NAMES = {
  replace: '--replace',
  lines: '--max-lines',
  count: '--max-args',
} as const;

function parse(args: readonly string[], ctx: CommandContext): Options {
  const say = (message: string): void => ctx.stderr.write(`xargs: ${message}\n`);
  const fail = (message: string): never => {
    say(message);
    throw new Stop(1);
  };
  const most = mostChars(ctx.env);
  const options: Options = {
    lines: 0,
    count: 0,
    size: Math.min(CHARS, most),
    procs: 1,
    skipEmpty: false,
    strict: false,
    trace: false,
    command: [],
  };
  const numberOf = (letter: string, value: string, least: number, limit: number): number => {
    if (!/^\s*[-+]?\d+$/u.test(value))
      return fail(`invalid number "${value}" for -${letter} option\n${tryHelp('xargs')}`);
    const n = Number(value);
    if (n >= least && n <= limit) return n;
    const bound = n < least ? `>= ${least}` : `<= ${limit}`;
    const wrong = `value ${value} for -${letter} option should be ${bound}`;
    if (letter !== 's') return fail(`${wrong}\n${tryHelp('xargs')}`);
    say(wrong);
    return n < least ? least : limit;
  };
  /** Of `-I`, `-L` and `-n` the last one holds. */
  const only = (kept: keyof typeof NAMES, as: string): void => {
    for (const other of ['lines', 'count', 'replace'] as const) {
      if (other === kept || options[other] === undefined || options[other] === 0) continue;
      const pair = `${NAMES[other]} and ${as}`;
      say(
        `warning: options ${pair} are mutually exclusive, ignoring previous ${NAMES[other]} value`,
      );
      if (other === 'replace') options.replace = undefined;
      else options[other] = 0;
    }
  };
  let end: string | undefined;
  for (const option of getopt('xargs', args, TABLE, options.command)) {
    if (option.error !== undefined) {
      ctx.stderr.write(`${option.error}\n`);
      throw new Stop(1);
    }
    const { name, value } = option;
    switch (name) {
      case '0':
        options.delimiter = 0;
        break;
      case 'a':
        options.file = value;
        break;
      case 'd': {
        const delimiter = delimiterOf(value);
        options.delimiter = typeof delimiter === 'number' ? delimiter : fail(delimiter);
        break;
      }
      case 'E':
      case 'e':
        end = value || undefined;
        break;
      case 'I':
      case 'i':
        only('replace', '--replace/-I/-i');
        options.replace = name === 'i' ? value || '{}' : value;
        break;
      case 'L':
      case 'l': {
        const lines = name === 'l' && !value ? 1 : numberOf(name, value, 1, Number.MAX_VALUE);
        only('lines', name === 'L' ? '-L' : '--max-lines/-l');
        options.lines = lines;
        break;
      }
      case 'n': {
        const count = numberOf(name, value, 1, Number.MAX_VALUE);
        // `-I` is one at a time already.
        if (count === 1 && options.replace !== undefined) break;
        only('count', '--max-args/-n');
        options.count = count;
        break;
      }
      case 's':
        options.size = numberOf(name, value, 1, most);
        break;
      case 'P':
        options.procs = numberOf(name, value, 0, 2 ** 31 - 1);
        break;
      case 'r':
        options.skipEmpty = true;
        break;
      case 't':
        options.trace = true;
        break;
      case 'x':
        options.strict = true;
        break;
      default:
        throw new NotImplementedError(`shell.xargs.${name.startsWith('-') ? name : `-${name}`}`);
    }
  }
  if (options.delimiter === undefined) options.end = end;
  else if (end !== undefined) say('warning: the -E option has no effect if -0 or -d is used.\n');
  if (options.lines > 0) options.strict = true;
  if (options.command.length === 0) options.command = ['echo'];
  return options;
}

/** `/dev/null`. */
const EMPTY: StdinReader = { read: async () => null, ready: () => 'file' };
/** How long it may hold the event loop, ms: a cancel arrives as an event. */
const TURN = 50;

class Run {
  private readonly running = new Set<Promise<void>>();
  /** By the order they started in. */
  private readonly ended: [order: number, ShellCommandResult][] = [];
  private started = 0;
  /** What ends is taken in at once; else before the next one starts, by the order they started in. */
  private waiting = false;
  /** Of the failures taken in, the highest. */
  private status = 0;
  /** 255 or a signal, taken in before the end of the input: nothing more starts. */
  private stop = 0;
  /** No more input. */
  private last = false;
  private thrown?: { readonly error: unknown };
  private turn = dateNow();

  constructor(
    private readonly options: Options,
    private readonly programs: EnvPrograms,
    private readonly ctx: CommandContext,
    /** A key ended xargs, which listens for none: it says and starts nothing more, its programs may go on. */
    private readonly died: () => boolean,
  ) {}

  async all(input: StdinReader): Promise<number> {
    let own = 0;
    try {
      await this.read(input);
    } catch (error) {
      if (error instanceof XargsLineError) {
        this.say(error.message);
        own = 1;
      } else if (error instanceof Stop) own = error.status;
      else throw error;
    } finally {
      this.last = true;
      this.waiting = true;
      this.takeIn();
      while (this.running.size > 0) await Promise.all(this.running);
    }
    if (this.thrown) throw this.thrown.error;
    if (this.ctx.signal?.aborted) return 130;
    return this.status || this.stop || own;
  }

  private async read(input: StdinReader): Promise<void> {
    const { command, replace, delimiter, end, size, count, lines, skipEmpty } = this.options;
    const strict = this.options.strict && lines + count > 0;
    // With `-I` every item has a line of its own.
    const line =
      replace === undefined ? new CommandLine(command, { size, count, strict }) : undefined;
    /** Input lines in it. */
    let ended = 0;
    const run = async (): Promise<void> => {
      if (!line) return;
      ended = 0;
      await this.exec(line.take());
    };
    const splitting = {
      ...(delimiter !== undefined && { delimiter }),
      ...(end !== undefined && { end }),
      lines: replace !== undefined,
    };
    const items = new Items(splitting, line?.room ?? size - 1);
    const { signal } = this.ctx;
    for (let over = false; !over && !signal?.aborted; ) {
      const chunk = await input.read(signal);
      if (signal?.aborted) return;
      over = chunk === null;
      for (const item of chunk ? items.read(chunk) : items.rest()) {
        if (item.kind === 'end') over = true;
        if (item.kind === 'end') break;
        if (item.kind === 'nul')
          this.say(
            'WARNING: a NUL character occurred in the input.  It cannot be passed through in the argument list.  Did you mean to use the --null option?',
          );
        else if (item.kind === 'error') {
          if (!this.options.strict && line && line.taken > 0) await run();
          this.fail(item.message);
        } else if (item.kind === 'argument') {
          if (line) {
            if (!line.add(item.text, item.size)) {
              await run();
              line.add(item.text, item.size);
            }
            if (line.full) await run();
          } else {
            await this.exec(replaced(command, replace ?? '', item, size));
            // GNU: of the first item none of the command is taken off, of the next ones its name.
            items.limit = size - enc.encode(command[0]).length - 2;
          }
        } else if (lines > 0) {
          if (item.counted) ended++;
          if (ended >= lines) await run();
        }
      }
    }
    if (!line || signal?.aborted) return;
    if (line.taken > 0 || (this.started === 0 && !skipEmpty)) await run();
  }

  private say(message: string): void {
    if (!this.died()) this.ctx.stderr.write(`xargs: ${message}\n`);
  }

  private fail(message: string): never {
    this.say(message);
    throw new Stop(1);
  }

  private async exec(words: readonly string[]): Promise<void> {
    const { ctx } = this;
    const { procs, trace } = this.options;
    const order = this.started++;
    this.takeIn();
    this.waiting = true;
    while (procs > 0 && this.running.size >= procs) await Promise.race(this.running);
    this.waiting = false;
    if (dateNow() - this.turn > TURN) {
      await new Promise<void>((resume) => setTimeout(resume));
      this.turn = dateNow();
      this.takeIn();
    }
    if (this.stop > 0 || this.thrown || ctx.signal?.aborted || this.died()) throw new Stop(0);
    if (trace) ctx.stderr.write(`${words.map(shellEscape).join(' ')}\n`);
    const [name, ...args] = words;
    this.programs.assertCommand?.(name!, args);
    const program = findProgram(this.programs, 'xargs', name!, ctx);
    if (typeof program !== 'function') {
      const { denied } = program;
      const why = denied ? 'Permission denied' : 'No such file or directory';
      this.say(`${name}: ${why}`);
      throw new Stop(denied ? 126 : 127);
    }
    const child = this.child(order, program, args).finally(() => this.running.delete(child));
    this.running.add(child);
  }

  private async child(order: number, program: ShellCommand, args: string[]): Promise<void> {
    const { ctx, options } = this;
    const { terminalInput, replaces: _, process, ...rest } = ctx;
    const own = {
      ...rest,
      ...((options.file ?? '-') === '-' ? { stdin: EMPTY } : terminalInput && { terminalInput }),
      ...(process && { process: { ...process, replace: false } }),
    };
    try {
      this.ended.push([order, await program(args, own)]);
      if (this.waiting) this.takeIn();
    } catch (error) {
      this.thrown ??= { error };
    }
  }

  private takeIn(): void {
    const name = this.options.command[0];
    for (const [, result] of this.ended.splice(0).sort(([a], [b]) => a - b)) {
      if (this.ctx.signal?.aborted) return;
      const { code, signal } = typeof result === 'number' ? { code: result, signal: null } : result;
      let status = code === 0 ? 0 : 123;
      if (signal !== null) {
        this.say(`${name}: terminated by signal ${shellCommandExitCode(result) - 128}`);
        status = 125;
      } else if (code === 255) {
        this.say(`${name}: exited with status 255; aborting`);
        status = 124;
      }
      if (status > 123 && !this.last && this.stop === 0) {
        this.stop = status;
        // Of the failures before it nothing is left.
        this.status = 0;
      } else this.status = Math.max(this.status, status);
    }
  }
}

/** `oneProcess`: whatever `-P` says. */
export function xargsCmd(programs: EnvPrograms, oneProcess: boolean): ShellCommand {
  return async (args, ctx) => {
    try {
      const options = parse(args, ctx);
      if (oneProcess) options.procs = 1;
      const input = inputOf(options.file, ctx);
      if (typeof input === 'number') return input;
      const all: Parameters<typeof runForegroundSh>[1] = async ({ signal, foreground }, died) => {
        const run = new Run(options, programs, { ...ctx, signal, foreground }, died);
        const code = await run.all(input);
        return signal?.aborted ? { code: null, signal: 'SIGINT' } : { code, signal: null };
      };
      return await runForegroundSh(ctx, all, startedDeaf(ctx));
    } catch (error) {
      if (error instanceof Stop) return error.status;
      throw error;
    }
  };
}

/** What xargs reads its items from, or its status without it. */
function inputOf(file: string | undefined, ctx: CommandContext): StdinReader | number {
  if (file === undefined || file === '-') {
    if (ctx.stdin) return ctx.stdin;
    ctx.stderr.write('xargs: no input is connected\n');
    return 1;
  }
  try {
    let bytes: Uint8Array | null = commandFileSystem(ctx).readFileBytesSync(
      readPath(ctx.cwd, file),
    );
    return {
      read: async () => {
        const chunk = bytes;
        bytes = null;
        return chunk;
      },
    };
  } catch (error) {
    if (!(error instanceof VfsError)) throw error;
    // Opened, and nothing to read.
    if (error.code === 'EISDIR') return EMPTY;
    ctx.stderr.write(`xargs: Cannot open input file ${quoteName(file)}: ${strerror(error)}\n`);
    return 1;
  }
}
