/** What the terminal's shell runs in its own realm. */
import { SIGNALS, type SignalName } from '@riftydev/io';
import { eitherSignal } from './abort-race.ts';
import { IGNORED, type ShellProcesses, type Waited, machineOf } from './processes.ts';
import type { State } from './shell-state.ts';
import type { Shell } from './shell.ts';
import type { CommandContext, ForegroundSignals, ProcessExit, RunOptions } from './types.ts';

/** What its own run gets: the command's terminal, and the run's own cancel and foreground. */
type ShScope = Pick<
  CommandContext,
  | 'signal'
  | 'foreground'
  | 'isTTY'
  | 'stderrIsTTY'
  | 'outputs'
  | 'cols'
  | 'rows'
  | 'stdin'
  | 'terminal'
  | 'terminalInput'
  | 'hostRun'
> &
  Pick<RunOptions, 'listenInt'> & {
    readonly process?: number;
    readonly machine?: number;
    readonly waited?: Waited;
    readonly beside: boolean;
    readonly awaitAbortSettlement: true;
  };

/**
 * A key the shell does not catch ends it whatever its
 * programs make of the same key. It starts nothing more (`died`), and stops once they have ended.
 */
export async function runForegroundSh(
  ctx: CommandContext,
  run: (scope: ShScope, died: () => boolean) => Promise<ProcessExit>,
  /** The sh's own; absent: another program stands there. */
  state?: State,
  listenInt?: State['listen'],
): Promise<ProcessExit> {
  const { foreground, signal } = ctx;
  const scope: ShScope = {
    signal,
    isTTY: ctx.isTTY,
    stderrIsTTY: ctx.stderrIsTTY,
    outputs: ctx.outputs,
    cols: ctx.cols,
    rows: ctx.rows,
    stdin: ctx.stdin,
    terminal: ctx.terminal,
    ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
    ...(ctx.process ? { process: ctx.process.pid } : {}),
    ...(ctx.process?.machine !== undefined && { machine: ctx.process.machine }),
    ...(ctx.process?.waited && { waited: ctx.process.waited }),
    beside: ctx.table !== undefined || ctx.process?.waited !== undefined,
    hostRun: ctx.hostRun,
    awaitAbortSettlement: true,
  };
  if (foreground === undefined)
    return run({ ...scope, ...(listenInt && { listenInt }) }, () => false);
  const line = new AbortController();
  const cancel = (): void => line.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  let died: SignalName | undefined;
  let programs = 0;
  const own: ForegroundSignals = {
    outer: foreground,
    get ending() {
      return foreground.ending;
    },
    join(deliver) {
      programs++;
      const leave = foreground.join((sent) => {
        if (!IGNORED.has(sent) && !(sent === 'SIGINT' && state?.catchesInt)) died ??= sent;
        deliver(sent);
      });
      return (diedOf) => {
        if (--programs === 0 && died !== undefined) line.abort();
        leave(died ?? diedOf);
      };
    },
  };
  // While it catches INT it is a program of its terminal itself, between two commands too.
  let leave: ReturnType<ForegroundSignals['join']> | undefined;
  const hear: State['listen'] = (listener) => {
    listenInt?.(listener);
    leave?.(null);
    leave =
      listener &&
      foreground.join((sent) => {
        if (sent === 'SIGINT') listener();
        else if (!IGNORED.has(sent)) {
          died ??= sent;
          if (programs === 0) line.abort();
        }
      });
  };
  try {
    const exit = await run(
      { ...scope, signal: line.signal, foreground: own, ...(state && { listenInt: hear }) },
      () => died !== undefined,
    );
    if (died === undefined) return exit;
    if (died === 'SIGINT') return { code: null, signal: died };
    return { code: 128 + SIGNALS[died], signal: null };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/** A stop is no end. */
const STOPS = new Set<SignalName>(['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU']);

/**
 * A command that waits for a program is of the program's group: a signal the line's foreground gives
 * the program meanwhile, or the machine gives the command's process, is the command's own end,
 * whatever the program makes of it. The program loses nothing by that: the command ends (`died`) once
 * it has. `survives`: what else does not end it (each signal: `shell-command-signals.parity.test.ts`);
 * `name`: the command's, as `ps` shows it.
 */
export async function inGroup<T>(
  ctx: CommandContext,
  wait: (ctx: CommandContext) => Promise<T>,
  survives: readonly SignalName[],
  name: string,
): Promise<{ readonly result: T; readonly died?: SignalName }> {
  const { foreground, process } = ctx;
  let died: SignalName | undefined;
  const heard = (sent: SignalName): void => {
    if (!IGNORED.has(sent) && !STOPS.has(sent) && !survives.includes(sent)) died ??= sent;
  };
  // Where the table makes it a process of the machine's (a program's sh): the program under it.
  const own =
    process && !process.replace ? ctx.table?.command?.(name, machineOf(process), heard) : undefined;
  try {
    const result = await wait({
      ...ctx,
      // A bash it runs has that process for its own, as `$$`.
      ...(process && {
        process: own
          ? { pid: own.pid, replace: true, waited: 'process' as const }
          : { ...process, waited: 'place' as const },
      }),
      // `timeout` signals what it runs here, in a program's sh too.
      ...(foreground && {
        foreground: {
          get ending() {
            return foreground.ending;
          },
          join: (deliver) =>
            foreground.join((sent) => {
              heard(sent);
              deliver(sent);
            }),
        },
      }),
    });
    if (died === undefined) return { result };
    // The group hears of it as of a program's end: of Ctrl-C a typed line ends too.
    foreground?.join(() => {})(died);
    return { result, died };
  } finally {
    own?.close();
  }
}

/** A sh started here has its own PID unless it takes the caller's place. */
export async function runShellProcess(
  ctx: CommandContext,
  processes: ShellProcesses,
  shell: Shell,
  state: State,
  line: string,
  caller: State | undefined,
): Promise<ProcessExit> {
  state.deaf = caller?.ignoresInt === true;
  const stop = new AbortController();
  const own =
    ctx.process?.replace || ctx.replaces
      ? undefined
      : processes.start(ctx.executable ? 'bash' : 'sh', ctx.process?.pid, (sent) =>
          stop.abort(sent),
        );
  const inherited = ctx.process?.waited === 'process' ? undefined : caller?.top.listen;
  const listenInt = own ? own.listenInt : inherited;
  const signal = ctx.signal && eitherSignal(ctx.signal, stop.signal);
  try {
    const exit = await runForegroundSh(
      { ...ctx, signal: signal?.signal ?? stop.signal },
      async (scope) => {
        const result = await shell.run(line, {
          onOutput: (bytes, stream) => (stream === 'stdout' ? ctx.stdout : ctx.stderr).write(bytes),
          ...scope,
          ...(own && { process: own.pid }),
          ...(own && ctx.process && { machine: machineOf(ctx.process) }),
        });
        return result.exit;
      },
      state,
      listenInt,
    );
    return stop.signal.aborted ? { code: null, signal: stop.signal.reason } : exit;
  } finally {
    signal?.leave();
    own?.close();
  }
}
