/**
 * `xargs [OPTION]… [COMMAND [INITIAL-ARGS]…]` as GNU findutils 4.10. COMMAND is found as `env` finds
 * one and reads nothing (`/dev/null`), or with `-a` the shell's own input. `-p`, `-o`,
 * `--process-slot-var`, `--show-limits`, `--help` and `--version` are refused by name.
 */

import { NotImplementedError, shellCommandExitCode } from '@riftydev/io';
import { VfsError } from '@riftydev/vfs/internal';
import { quoteName } from '../executable-file.ts';
import { runForegroundSh } from '../foreground-sh.ts';
import type { CommandContext, ShellCommand, ShellCommandResult, StdinReader } from '../types.ts';
import { type OptionTable, getopt, tryHelp } from './_getopt.ts';
import { commandFileSystem, enc, readPath, strerror } from './_shared.ts';
import { shellEscape } from './_shell-escape.ts';
import { type Item, Items } from './_xargs-items.ts';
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
      if (other === kept || !options[other]) continue;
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
      case 'l':
        only('lines', name === 'L' ? '-L' : '--max-lines/-l');
        options.lines = name === 'l' && !value ? 1 : numberOf(name, value, 1, Number.MAX_VALUE);
        break;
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

const EMPTY: StdinReader = { read: async () => null };
/** How long it may hold the event loop, ms: a cancel arrives as an event. */
const TURN = 50;

class Run {
  /** The last failure's. */
  private status = 0;
  /** Nothing more starts. */
  private stopped = false;
  private thrown?: { readonly error: unknown };
  private readonly running = new Set<Promise<void>>();
  private started = false;
  private turn = Date.now();
  /** The next command line, its bytes and input lines. */
  private words: string[] = [];
  private chars = 0;
  private lines = 0;
  /** What of it xargs' own line gives. */
  private initial: { readonly words: readonly string[]; readonly chars: number } | undefined;

  constructor(
    private readonly options: Options,
    private readonly programs: EnvPrograms,
    private readonly ctx: CommandContext,
    /** A key ended xargs, which listens for none; its programs may go on. */
    private readonly died: () => boolean,
  ) {}

  async all(input: StdinReader): Promise<number> {
    let own = 0;
    try {
      await this.read(input);
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      own = error.status;
    } finally {
      while (this.running.size > 0) await Promise.all(this.running);
    }
    if (this.thrown) throw this.thrown.error;
    if (this.ctx.signal?.aborted) return 130;
    return this.status || own;
  }

  private async read(input: StdinReader): Promise<void> {
    const { command, replace, delimiter, end, size, lines, skipEmpty } = this.options;
    if (replace === undefined) for (const word of command) await this.push(word);
    this.initial = { words: this.words, chars: this.chars };
    this.words = [...this.words];
    const splitting = {
      ...(delimiter !== undefined && { delimiter }),
      ...(end !== undefined && { end }),
      lines: replace !== undefined,
    };
    const items = new Items(splitting, size - this.chars - 1);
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
          if (!this.options.strict && replace === undefined && this.taken > 0) await this.exec();
          this.fail(item.message);
        } else if (item.kind === 'argument') {
          if (replace === undefined) await this.push(item.text, item.size);
          else await this.insert(item);
          // GNU: of the first item none of the command is taken off, of the next ones its name.
          if (replace !== undefined) items.limit = size - enc.encode(command[0]).length - 2;
        } else if (lines > 0) {
          if (item.counted) this.lines++;
          if (this.lines >= lines) await this.exec();
        }
      }
    }
    if (replace !== undefined || signal?.aborted) return;
    if (this.taken > 0 || (!this.started && !skipEmpty)) await this.exec();
  }

  /** The arguments the next command line has from the input. */
  private get taken(): number {
    return this.initial === undefined ? 0 : this.words.length - this.initial.words.length;
  }

  private say(message: string): void {
    this.ctx.stderr.write(`xargs: ${message}\n`);
  }

  private fail(message: string): never {
    this.say(message);
    throw new Stop(1);
  }

  private async push(word: string, size = enc.encode(word).length): Promise<void> {
    const { options } = this;
    const { count } = options;
    if (this.chars + size + 1 > options.size) {
      if (this.taken === 0) this.fail('cannot fit single argument within argument list size limit');
      if (options.replace !== undefined || (options.strict && options.lines + count > 0))
        this.fail('argument list too long');
      await this.exec();
    }
    this.words.push(word);
    this.chars += size + 1;
    if (count > 0 && this.taken === count) await this.exec();
  }

  /** `-I`: the command line with the item in it. */
  private async insert({ text, size, cut }: Extract<Item, { kind: 'argument' }>): Promise<void> {
    const { command, replace = '', size: most } = this.options;
    const [name, ...rest] = command;
    this.words = [];
    this.chars = 0;
    await this.push(name!);
    for (const word of rest) {
      const parts = replace === '' ? [word] : word.split(replace);
      const lengths = parts.map((part) => enc.encode(part).length);
      let left = most - 1;
      const take = (bytes: number): void => {
        if (left <= bytes || replace === '') this.fail('command too long');
        left -= bytes;
      };
      for (const [i, part] of parts.entries()) {
        if (i > 0) take(size);
        if (part !== '' || i < parts.length - 1) take(lengths[i]!);
      }
      const length = most - 1 - left;
      await this.push(cut && parts.length > 1 ? parts[0] + text : parts.join(text), length);
    }
    await this.exec();
  }

  private async exec(): Promise<void> {
    const { words, ctx } = this;
    const { procs, trace } = this.options;
    this.words = [...(this.initial?.words ?? [])];
    this.chars = this.initial?.chars ?? 0;
    this.lines = 0;
    this.started = true;
    while (procs > 0 && this.running.size >= procs) await Promise.race(this.running);
    if (Date.now() - this.turn > TURN) {
      await new Promise((resume) => setTimeout(resume));
      this.turn = Date.now();
    }
    if (this.stopped || this.thrown || ctx.signal?.aborted || this.died()) throw new Stop(0);
    if (trace) ctx.stderr.write(`${words.map(shellEscape).join(' ')}\n`);
    const [name, ...args] = words;
    this.programs.assertCommand?.(name!, args);
    const program = findProgram(this.programs, 'xargs', name!, ctx);
    if (typeof program !== 'function') {
      const { denied } = program;
      const why = denied ? 'Permission denied' : 'No such file or directory';
      this.status = denied ? 126 : 127;
      this.fail(`${name}: ${why}`);
    }
    const child: Promise<void> = this.child(name!, program, args)
      .catch((error: unknown) => {
        this.thrown ??= { error };
      })
      .finally(() => this.running.delete(child));
    this.running.add(child);
  }

  private async child(name: string, program: ShellCommand, args: string[]): Promise<void> {
    const { ctx, options } = this;
    const { terminalInput: _, ...rest } = ctx;
    const own = {
      ...((options.file ?? '-') === '-' ? { ...rest, stdin: EMPTY } : ctx),
      ...(ctx.process ? { process: { ...ctx.process, replace: false } } : {}),
    };
    this.ended(name, await program(args, own));
  }

  private ended(name: string, result: ShellCommandResult): void {
    if (this.ctx.signal?.aborted || this.died()) return;
    const { code, signal } = typeof result === 'number' ? { code: result, signal: null } : result;
    if (signal !== null) {
      this.say(`${name}: terminated by signal ${shellCommandExitCode(result) - 128}`);
      this.status = 125;
      this.stopped = true;
    } else if (code === 255) {
      this.say(`${name}: exited with status 255; aborting`);
      this.status = 124;
      this.stopped = true;
    } else if (code !== 0) this.status = 123;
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
      return await runForegroundSh(ctx, async ({ signal, foreground }, died) => {
        const run = new Run(options, programs, { ...ctx, signal, foreground }, died);
        return { code: await run.all(input), signal: null };
      });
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
