/**
 * `timeout [-s SIGNAL] [-k DURATION] [-pfv] DURATION COMMAND [ARG]…`, as GNU coreutils 9.7: the
 * command and its descendants get SIGNAL when the time is up, and SIGKILL `-k` later. Status 124,
 * the command's own with `-p`, 137 after SIGKILL; 125 its own failure, 126/127 the command's.
 *
 * What gets a signal here is a program (`node`, `npm`: `ctx.foreground`), each time anew. A command
 * of this shell (`sleep`, `sh -c`) has no listeners: it ends, once no program under it is left.
 */

import {
  NotImplementedError,
  SIGNALS,
  type SignalName,
  isSignalName,
  shellCommandExitCode,
  signalName,
} from '@riftydev/io/internal/primitives';
import type {
  CommandContext,
  ForegroundSignals,
  ShellCommand,
  StdinReader,
  Writer,
} from '../types.ts';
import type { OptionTable } from './_getopt.ts';
import type { EnvPrograms } from './env.ts';
import type { TimeoutParts } from './timeout.ts';

const OPTIONS: OptionTable = {
  short: 'fk:ps:v',
  long: {
    foreground: 'f',
    'kill-after': 'k:',
    'preserve-status': 'p',
    signal: 's:',
    verbose: 'v',
    help: '--help',
    version: '--version',
  },
  leading: true,
};

/** A signal's number, 0 for none. */
type SignalNumber = number;

interface Request {
  signal: SignalNumber;
  seconds: number;
  killAfter: number;
  preserve: boolean;
  verbose: boolean;
  readonly command: readonly string[];
}

/** They stop a process until SIGCONT; a program here cannot be stopped. */
const STOPS = new Set(['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']);
/** They end no program that does not ask for it. */
const HARMLESS = new Set(['SIGCHLD', 'SIGURG', 'SIGWINCH', 'SIGCONT']);
const LAST_SIGNAL = 64;

/** coreutils `operand2sig`: a number (128 + n too), or a name in any case, `SIG` left out or not. */
function parseSignal(word: string): SignalNumber | null {
  let number: number;
  if (/^\d+$/u.test(word)) {
    number = Number(word);
    if (number > LAST_SIGNAL && number < 256) number &= 127;
  } else {
    const name = word.toUpperCase().replace(/^SIG/u, '').replace(/^CLD$/u, 'CHLD');
    const full = `SIG${name}`;
    if (name === 'EXIT') return 0;
    if (/^RTM(?:IN(?:\+\d+)?|AX(?:-\d+)?)$/u.test(name)) number = LAST_SIGNAL;
    else if (isSignalName(full)) number = SIGNALS[full];
    else return null;
  }
  if (number > LAST_SIGNAL) return null;
  const known = signalName(number);
  if (number !== 0 && (known === undefined || STOPS.has(known))) {
    throw new NotImplementedError(
      `shell.timeout.-s ${word}`,
      known === undefined ? 'real-time signals' : 'a stopped process',
    );
  }
  return number;
}

/** The request, or what `timeout` says of a line it does not take. */
function parse(
  args: readonly string[],
  { getopt, tryHelp, parseDuration, quoteName }: TimeoutParts,
): Request | string {
  const operands: string[] = [];
  const request = { signal: SIGNALS.SIGTERM as number, killAfter: 0, preserve: false };
  let verbose = false;
  const refused = (what: string): string => `timeout: ${what}\n${tryHelp('timeout')}`;
  const badTime = (word: string): string => refused(`invalid time interval ${quoteName(word)}`);
  for (const option of getopt('timeout', args, OPTIONS, operands)) {
    if (option.error !== undefined) return option.error;
    const { name, value } = option;
    if (name === 'k') {
      const seconds = parseDuration(value);
      if (seconds === null) return badTime(value);
      request.killAfter = seconds;
    } else if (name === 's') {
      const signal = parseSignal(value);
      if (signal === null) return refused(`${quoteName(value)}: invalid signal`);
      request.signal = signal;
    } else if (name === 'p') request.preserve = true;
    else if (name === 'v') verbose = true;
    // `-f`: a program's children end with it here, so they get its signal in any case.
    else if (name !== 'f') throw new NotImplementedError(`shell.timeout.${name}`);
  }
  const [duration, ...command] = operands;
  if (duration === undefined || command.length === 0) return tryHelp('timeout');
  const seconds = parseDuration(duration);
  return seconds === null ? badTime(duration) : { ...request, verbose, seconds, command };
}

/** The programs under `timeout`: they get its signals, and those of the terminal it is on. */
class Programs implements ForegroundSignals {
  readonly #running = new Set<(signal: SignalName) => void>();
  readonly #cut = new AbortController();
  /** The last signal sent that ends what does not catch it. */
  #fatal: SignalName | null = null;
  /** A program took part: its end is the command's, if the command is a program. */
  started = false;

  constructor(private readonly terminal: ForegroundSignals | undefined) {}

  get ending(): ForegroundSignals['ending'] {
    return this.terminal?.ending ?? 'SIGTERM';
  }

  /** Aborts when the signal ends what is no program. */
  get cut(): AbortSignal {
    return this.#cut.signal;
  }

  /** The status of what the signal ended. */
  get killed(): number {
    return 128 + SIGNALS[this.#fatal!];
  }

  join(deliver: (signal: SignalName) => void): (diedOf: string | null) => void {
    this.started = true;
    this.#running.add(deliver);
    const leave = this.terminal?.join(deliver);
    return (diedOf) => {
      this.#running.delete(deliver);
      // Of the terminal's Ctrl-C the line ends; of a signal from here it goes on.
      leave?.(this.#fatal === null ? diedOf : null);
      this.#endLine();
    };
  }

  send(signal: SignalName): void {
    if (!HARMLESS.has(signal)) this.#fatal = signal;
    for (const deliver of [...this.#running]) deliver(signal);
    this.#endLine();
  }

  /** Nothing hosts an orphan here: the line waits for its programs, then ends. */
  #endLine(): void {
    if (this.#fatal !== null && this.#running.size === 0) this.#cut.abort();
  }
}

/** `command` ends when `cut` does, heeding it or not: it reads and writes nothing more. */
function mortal(
  command: ShellCommand,
  cut: AbortSignal,
  { eitherSignal }: TimeoutParts,
): ShellCommand {
  const until = (writer: Writer): Writer => ({
    write: (chunk) => {
      if (!cut.aborted) writer.write(chunk);
    },
  });
  return (args, ctx) =>
    new Promise((resolve, reject) => {
      const end = (): void => resolve(0);
      cut.addEventListener('abort', end, { once: true });
      const { stdin } = ctx;
      const read: StdinReader['read'] = async (signal, length) => {
        if (!signal) return stdin!.read(cut, length);
        const either = eitherSignal(signal, cut);
        try {
          return await stdin!.read(either.signal, length);
        } finally {
          either.leave();
        }
      };
      const stdout = until(ctx.stdout);
      command(args, {
        ...ctx,
        stdout,
        stderr: until(ctx.stderr),
        ...(stdin && { stdin: { read } }),
      })
        .then(resolve, reject)
        .finally(() => cut.removeEventListener('abort', end));
    });
}

export function timeout(programs: EnvPrograms, parts: TimeoutParts): ShellCommand {
  const { after, eitherSignal, findProgram, quoteName, ShellCommandLifecycleError } = parts;
  return async (args, ctx) => {
    const request = parse(args, parts);
    if (typeof request === 'string') {
      ctx.stderr.write(`${request}\n`);
      return 125;
    }
    // Cancelled while this module was on its way.
    if (ctx.signal?.aborted) return 130;
    const { command, seconds, killAfter, preserve, verbose } = request;
    const [name, ...operands] = command as [string, ...string[]];
    const under = new Programs(ctx.foreground);
    let sent = false;
    let killed = false;
    let cancel = (): void => {};
    const send = (number: SignalNumber): void => {
      sent = true;
      const signal = signalName(number);
      if (verbose) {
        const said = signal?.slice('SIG'.length) ?? 'EXIT';
        ctx.stderr.write(`timeout: sending signal ${said} to command ${quoteName(name)}\n`);
      }
      killed = signal === 'SIGKILL';
      if (killAfter > 0 && !killed) cancel = after(killAfter, () => send(SIGNALS.SIGKILL), true);
      if (signal !== undefined) under.send(signal);
    };
    if (seconds > 0) cancel = after(seconds, () => send(request.signal), true);

    let own = false;
    const shell = (file: string): ShellCommand | undefined => {
      const found = programs.shell(file);
      if (found === undefined) return undefined;
      const run = mortal(found, under.cut, parts);
      return (argv, at) => {
        own = true;
        return run(argv, at);
      };
    };
    const either = ctx.signal && eitherSignal(ctx.signal, under.cut);
    // A child of `timeout`, which stays: it takes neither the process of `exec` nor the job's.
    const { replaces: _, process, ...rest } = ctx;
    const at: CommandContext = {
      ...rest,
      ...(process && { process: { ...process, replace: false } }),
      foreground: under,
      signal: either?.signal ?? under.cut,
    };
    /** The signal ended the command itself, not a program that answers for it. */
    const died = (): boolean => under.cut.aborted && (own || !under.started);
    let result: Awaited<ReturnType<ShellCommand>>;
    try {
      programs.assertCommand?.(name, operands);
      const program = findProgram({ ...programs, shell }, 'timeout', name, at);
      if (typeof program === 'function') result = await program(operands, at);
      else {
        const why = program.denied ? 'Permission denied' : 'No such file or directory';
        ctx.stderr.write(`timeout: failed to run command ${quoteName(name)}: ${why}\n`);
        return program.denied ? 126 : 127;
      }
    } catch (error) {
      if (!under.cut.aborted || error instanceof ShellCommandLifecycleError) throw error;
      result = under.killed;
    } finally {
      cancel();
      either?.leave();
    }
    if (!sent) return result;
    const status = died() ? under.killed : shellCommandExitCode(result);
    return preserve || (killed && status === 128 + SIGNALS.SIGKILL) ? status : 124;
  };
}
