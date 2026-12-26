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
import type { LineReader } from '../fds.ts';
import type {
  CommandContext,
  ForegroundSignals,
  ProcessExit,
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
const LAST_SIGNAL = 64;
/** GNU's `timeout` catches these, and the signal of its `-s`; of others it dies alone. */
const CAUGHT = new Set<SignalName>(['SIGTERM', 'SIGHUP', 'SIGINT', 'SIGQUIT']);
/** From `RTMIN` to `RTMAX`. */
const REAL_TIME = 30;

/** coreutils `operand2sig`: a number (a wait status too), or a name in any case, `SIG` left out or not. */
function parseSignal(word: string): SignalNumber | null {
  let number: number;
  if (/^\d+$/u.test(word)) {
    number = Number(word);
    if (number > 2 ** 31 - 1) return null;
    if (number > LAST_SIGNAL) number &= number < 256 ? 127 : 255;
  } else {
    if (/[^ -~]/u.test(word)) return null; // `ı` has the upper case of `i`.
    const name = word.toUpperCase().replace(/^SIG/u, '').replace(/^CLD$/u, 'CHLD');
    const full = `SIG${name}`;
    if (name === 'EXIT') return 0;
    const realTime = /^RTM(?:IN(?:\+(\d+))?|AX(?:-(\d+))?)$/u.exec(name);
    if (realTime && Number(realTime[1] ?? realTime[2] ?? 0) <= REAL_TIME) number = LAST_SIGNAL;
    else if (isSignalName(full)) number = SIGNALS[full];
    else if (/^\d+$/u.test(name)) number = Number(name);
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

/** The programs under `timeout`: they get its signals. */
class Programs implements ForegroundSignals {
  readonly #running = new Set<(signal: SignalName) => void>();
  readonly #cut = new AbortController();
  readonly #over = new AbortController();
  /** The last signal sent that ends what does not catch it. */
  #fatal: SignalName | null = null;
  /** What the last program to end died of; the signal that ended the command itself. */
  diedOf: string | null = null;

  constructor(
    private readonly terminal: ForegroundSignals | undefined,
    private readonly ignored: ReadonlySet<SignalName>,
  ) {}

  get running(): boolean {
    return this.#running.size > 0;
  }

  get ending(): ForegroundSignals['ending'] {
    return this.terminal?.ending ?? 'SIGTERM';
  }

  /** Aborts at a signal that ends the command itself: no program was there to take it. */
  get cut(): AbortSignal {
    return this.#cut.signal;
  }

  /** Aborts then too, and when the last program that took such a signal has ended. */
  get over(): AbortSignal {
    return this.#over.signal;
  }

  /** How the signal ends what does not catch it. */
  get killed(): ProcessExit {
    return { code: null, signal: this.#fatal! };
  }

  join(deliver: (signal: SignalName) => void): (diedOf: string | null) => void {
    this.#running.add(deliver);
    return (diedOf) => {
      this.#running.delete(deliver);
      this.diedOf = diedOf;
      this.#endLine();
    };
  }

  send(signal: SignalName): void {
    if (!this.ignored.has(signal)) {
      this.#fatal = signal;
      if (this.#running.size === 0) {
        this.diedOf = signal;
        this.#cut.abort();
      }
    }
    for (const deliver of [...this.#running]) deliver(signal);
    this.#endLine();
  }

  /** Nothing hosts an orphan here: the line waits for its programs, then ends. */
  #endLine(): void {
    if (this.#fatal !== null && this.#running.size === 0) this.#over.abort();
  }
}

/**
 * `command` ends when `cut` does, heeding it or not: it reads and writes nothing more. Its input
 * ends with the line too, as without `timeout`.
 */
function mortal(
  command: ShellCommand,
  cut: AbortSignal,
  { eitherSignal, interruptible }: TimeoutParts,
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
      const stdin: (StdinReader & Partial<LineReader>) | undefined = ctx.stdin;
      const read: StdinReader['read'] = async (signal, length) => {
        const either = eitherSignal(signal!, cut);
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
        ...(stdin && {
          stdin: interruptible(
            {
              read,
              ...(stdin.ready && { ready: () => stdin.ready!() }),
              ...(stdin.giveBack && { giveBack: stdin.giveBack }),
            },
            ctx.signal!,
          ),
        }),
      })
        .then(resolve, reject)
        .finally(() => cut.removeEventListener('abort', end));
    });
}

export function timeout(programs: EnvPrograms, parts: TimeoutParts): ShellCommand {
  const { after, eitherSignal, findProgram, IGNORED, quoteName, ShellCommandLifecycleError } =
    parts;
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
    const under = new Programs(ctx.foreground, IGNORED);
    let next = request.signal;
    let timedOut = false;
    let killed = false;
    let refused: NotImplementedError | undefined;
    const passed = new Set<SignalName | undefined>();
    /** The one alarm: a later one does not put it off. */
    let due = Number.POSITIVE_INFINITY;
    let cancel = (): void => {};
    const alarm = (): void => {
      timedOut = true;
      pass(next);
    };
    const wait = (time: number): void => {
      const at = performance.now() + time * 1000;
      if (at >= due) return;
      cancel();
      due = at;
      const ring = (): void => {
        due = Number.POSITIVE_INFINITY;
        alarm();
      };
      cancel = after(time, ring, true);
    };
    const killLater = (): void => {
      if (killAfter === 0) return;
      next = SIGNALS.SIGKILL;
      wait(killAfter);
    };
    const pass = (number: SignalNumber): void => {
      const signal = signalName(number);
      if (verbose) {
        const said = signal?.slice('SIG'.length).replace(/^IO$/u, 'POLL') ?? 'EXIT';
        ctx.stderr.write(`timeout: sending signal ${said} to command ${quoteName(name)}\n`);
      }
      killed = signal === 'SIGKILL';
      if (!killed) killLater();
      if (signal !== undefined) under.send(signal);
      passed.add(signal);
      if (!killed && signal !== 'SIGCONT') under.send('SIGCONT');
    };
    /** `timeout` itself is what gets a signal: the terminal's key, an outer `timeout`'s. */
    const leave = ctx.foreground?.join((signal) => {
      // Once, as GNU; a key is the whole group's: each press is the program's too.
      if (passed.has(signal) && signal !== 'SIGINT' && signal !== 'SIGQUIT') return;
      if (signal === 'SIGALRM') alarm();
      else if (signal === 'SIGKILL') under.send(signal);
      else if (CAUGHT.has(signal) || SIGNALS[signal] === request.signal) pass(SIGNALS[signal]);
      else if (!IGNORED.has(signal)) {
        refused ??= new NotImplementedError(
          'shell.timeout.nested-signal',
          `${signal} would end this timeout and leave ${quoteName(name)} running`,
        );
        under.send('SIGKILL');
      }
    });
    // Stop: a command of the shell is over for the line, heeding it or not.
    const stopped = (): void => (under.running ? killLater() : cancel());
    ctx.signal?.addEventListener('abort', stopped, { once: true });
    if (seconds > 0) wait(seconds);

    const shell = (file: string): ShellCommand | undefined => {
      const found = programs.shell(file);
      return found && mortal(found, under.cut, parts);
    };
    const either = ctx.signal && eitherSignal(ctx.signal, under.over);
    // A child of `timeout`, which stays: it takes neither the process of `exec` nor the job's. What
    // is sent to a `timeout` that is the process itself is passed on to it.
    const { replaces, process, ...rest } = ctx;
    const at: CommandContext = {
      ...rest,
      ...(replaces && { replaces: 'place' }),
      ...(process && { process: { ...process, replace: false } }),
      foreground: under,
      signal: either?.signal ?? under.over,
    };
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
      const refusal = error instanceof NotImplementedError;
      if (!under.over.aborted || refusal || error instanceof ShellCommandLifecycleError)
        throw error;
      result = under.killed;
    } finally {
      cancel();
      either?.leave();
      ctx.signal?.removeEventListener('abort', stopped);
      // Of Ctrl-C the line ends; of a signal from here it goes on.
      leave?.(timedOut ? null : under.diedOf);
    }
    if (refused) throw refused;
    const end = under.cut.aborted ? under.killed : result;
    if (!timedOut) return end;
    const status = shellCommandExitCode(end);
    // GNU's then dies of it too, whoever sent it.
    if ((typeof end !== 'number' && end.signal === 'SIGKILL') || (killed && status === 137))
      return { code: null, signal: 'SIGKILL' };
    return preserve ? status : 124;
  };
}
