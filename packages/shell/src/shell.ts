/**
 * The typed line's and `sh -c` line's shell: state across lines, how a command is found and run,
 * jobs, cancellation. The syntax tree is script-syntax.ts, its execution runner.ts.
 */

import { NotImplementedError, type SignalName, shellCommandExitCode } from '@riftydev/io';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { normalizePath, syncMirror } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { ABORTED, type AbortRace, abortRace } from './abort-race.ts';
import { missingOption } from './builtin-options.ts';
import type { BuiltinHost } from './builtin.ts';
import { builtinCommands } from './builtins.ts';
import { JOB_COMMAND_NAMES, isLineBuiltin, isMissingBuiltin } from './command-names.ts';
import { type CommandResolution, CommandResolver } from './command-resolver.ts';
import { suggestCommandName } from './command-suggestion.ts';
import { envCmd } from './commands/env.ts';
import { findCmd } from './commands/find.ts';
import { npx } from './commands/npx.ts';
import { shCmd } from './commands/sh.ts';
import { xargsCmd } from './commands/xargs.ts';
import { DEFAULT_PATH } from './executable-file.ts';
import { Display, type Fd, type Fds, NULL_FD, type OutputStream, writerOf } from './fds.ts';
import { tell } from './job-builtins.ts';
import { type Job, Jobs, programOf } from './jobs.ts';
import { type ShellCompletionResult, createShellCompleter } from './language-service.ts';
import { ShellCommandLifecycleError } from './lifecycle-error.ts';
import { lineBuiltin } from './line-builtins.ts';
import { type ShellProcesses, ownProcesses } from './processes.ts';
import { type Call, Runner, type RunnerHost } from './runner.ts';
import { KEYWORDS } from './script-commands.ts';
import { type LineOptions, RESERVED_WORDS, parseLine, parsePrompt } from './script-syntax.ts';
import type { Command, Source } from './script-tree.ts';
import { runFile } from './sh-file.ts';
import type { ShLine } from './sh-invocation.ts';
import { Exit, Jump, Return, State } from './shell-state.ts';
import type {
  CommandContext,
  ProcessExit,
  ShellCommand,
  ShellCommandResult,
  TerminalInput,
  TerminalResizeSource,
  Writer,
} from './types.ts';
import { refusedPrompts } from './xtrace.ts';

/**
 * Runs a resolved VFS Node entry and resolves its exit (ADR-0137/0362).
 * Receives the normalized absolute entry path, post-glob argv, and command
 * context (stdout/stderr/cwd/env/signal). The public name is retained for
 * compatibility with existing hosts.
 */
export type BinExecutor = (
  entryPath: string,
  args: string[],
  ctx: CommandContext,
) => Promise<ShellCommandResult>;

export interface ShellOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** Instance-local file namespace; omitted calls resolve the ambient sync mirror. */
  fileSystem?: FsSync;
  /** Host Node executor (ADR-0137/0362). Without it a resolved file exits 126. */
  execBin?: BinExecutor;
  /** Starts this machine's `sh` on a file (`$0`, args) as a process (ADR-0618). */
  execSh?: BinExecutor;
  /** Host policy boundary for every authoritative VFS mutation. */
  mutationGuard?: VfsMutationGuard;
  /** Synchronous namespace policy; never acquires the mutation FIFO. */
  assertPortablePaths?: (absolutePaths: readonly string[]) => void;
  /** Host policy at actual dispatch, after expansion and short-circuit selection. */
  assertCommand?: (name: string, args: readonly string[]) => void;
  /** False rejects every background operator before any command starts. */
  allowBackground?: boolean;
  /** The machine's processes: `&` adds to them, `kill` signals them. Absent: this shell's own jobs only. */
  processes?: ShellProcesses;
  /** The host runs one process at a time, in one realm: `xargs -P` starts no second one. */
  oneProcess?: boolean;
  /**
   * True: this Shell is `/bin/sh` (child_process `sh -c`) and finds a bare name
   * as dash's `execvp`: `PATH` only, past a file whose interpreter is absent.
   * The terminal (default) adds the upward `node_modules/.bin` and, as bash,
   * reports the first `PATH` hit's bad interpreter.
   */
  binSh?: boolean;
  /**
   * True: this Shell is one command started as a program (child_process `spawn('which', …)`): the
   * command itself is given, not searched; `which` reports what `execvp` finds on `PATH`.
   */
  program?: boolean;
  /**
   * Set: this Shell runs one `sh -c` line as dash, named so (`$0`) in its diagnostics. Unset:
   * a terminal's bash, which starts anew after `exit`.
   */
  shName?: string;
  /** That line's `$1`… and options. */
  sh?: Pick<ShLine, 'params' | 'options'>;
  /** The account's id: a typed line's `$UID` and `$EUID`. Unset: they have no value, and an expression refuses them. */
  uid?: number;
  /** The host provides npx as a file on PATH. */
  externalNpx?: boolean;
}

export interface RunResult {
  exitCode: number;
  /** Exact final executed command exit (ADR-0257). */
  exit: ProcessExit;
  stdout: string;
  stderr: string;
}

function isShellCommandLifecycleFailure(error: unknown): boolean {
  if (error instanceof ShellCommandLifecycleError) return true;
  return (
    error instanceof AggregateError &&
    (error.errors as readonly unknown[]).some((entry) => isShellCommandLifecycleFailure(entry))
  );
}

/** Stream identifier for `RunOptions.onChunk`. */
export type ChunkStream = OutputStream;

/**
 * Per-call options for {@link Shell.run}.
 *
 * `onChunk` fires synchronously, before capture, for what reaches the run's own
 * stdout and stderr as it is written; redirected and piped output does not. Keep
 * it fast. Optional and additive — omitting it preserves the blob-at-the-end contract.
 */
export interface RunOptions {
  readonly onChunk?: (chunk: string, stream: ChunkStream) => void;
  /** The same output as {@link onChunk}, as the exact bytes written (a pipe to a process). */
  readonly onOutput?: (bytes: Uint8Array, stream: ChunkStream) => void;
  /**
   * Host-supplied cancellation (Ctrl+C / SIGINT). When it fires, `run` aborts
   * its internal per-run controller and resolves with exit `130` even if a
   * handler never returns on its own (a `vite`/`node http` dev server) — the
   * foreground complement to background `&`. Cooperative, not a hard kill: the
   * handler observes `ctx.signal` and winds down (ADR-0089).
   */
  readonly signal?: AbortSignal;
  /**
   * Keep an aborted run owned until its command handler settles. Hosts that
   * supervise a physical child use this so teardown cannot acknowledge before
   * the child's exit event (ADR-0230). Default keeps the prompt-abort contract.
   */
  readonly awaitAbortSettlement?: boolean;
  /**
   * Whether the run's stdout sink is an interactive terminal. Propagated to
   * `ctx.isTTY` for non-redirected segments (a redirected/piped child always
   * gets a non-TTY context). Default `false` — the color-safe default (GNU
   * `--color=auto` emits no SGR when unsure).
   */
  readonly isTTY?: boolean;
  /** The same for stderr; default: the run has a terminal at all (stdout's or stdin's). */
  readonly stderrIsTTY?: boolean;
  readonly cols?: number;
  readonly rows?: number;
  /** Run-scoped live terminal dimensions for foreground process propagation. */
  readonly terminal?: TerminalResizeSource;
  readonly stdin?: CommandContext['stdin'];
  /** The terminal's line discipline when {@link stdin} reads it (ADR-0619). */
  readonly terminalInput?: TerminalInput;
  /** The process this shell is, when it is not the terminal's own. */
  readonly process?: number;
  /** The host's own mark of this run, handed to its commands as is, however late they start. */
  readonly hostRun?: unknown;
}

/** One run of a line, or of a job it started. */
interface Scope {
  readonly options: RunOptions;
  readonly display: Display;
  readonly signal: AbortSignal;
  readonly race: AbortRace['race'];
  /** The job this is; `lone`: the call depth of its only command, which is all of its process. */
  readonly job?: { readonly pid: number; readonly state: State; readonly lone: number | undefined };
}

/** Ctrl+C: the whole line ends; `exit`: how the command it cut ended. */
class Interrupted {
  constructor(readonly exit: ProcessExit = { code: null, signal: 'SIGINT' }) {}
}

/** Exit code for a command interrupted by SIGINT (128 + SIGINT(2)). */
const SIGINT_EXIT = 130;

/** Package managers that get a directed npm nudge instead of `command not found`. */
const PACKAGE_MANAGERS = new Set(['yarn', 'pnpm', 'bun']);

/** Directed nudge for a recognized package manager (rifty wires only npm). */
function packageManagerNudge(cmd: string): string | null {
  return PACKAGE_MANAGERS.has(cmd)
    ? `${cmd}: not available — rifty wires npm (try: npm install …)\n`
    : null;
}

export class Shell {
  private state: State;
  /** The shell as it started: what `exit` returns the terminal to. */
  private readonly start: () => State;
  /** The (sub)shell each command runs in: `cd` moves that one. */
  private readonly states = new WeakMap<CommandContext, State>();
  private readonly commands: Map<string, ShellCommand> = new Map();
  private readonly customCommands: Map<string, ShellCommand> = new Map();
  private readonly commandResolver: CommandResolver;
  /** Every job that runs, a subshell's too. */
  private readonly running = new Map<AbortController, Promise<void>>();
  private readonly processes: ShellProcesses;
  private readonly execBin?: BinExecutor;
  private readonly execSh?: BinExecutor;
  private readonly fileSystem?: FsSync;
  private readonly mutationGuard?: VfsMutationGuard;
  private readonly assertPortablePaths?: (absolutePaths: readonly string[]) => void;
  private readonly assertCommand?: ShellOptions['assertCommand'];
  private readonly allowBackground: boolean;
  private readonly oneProcess: boolean;
  private readonly binSh: boolean;
  private readonly shName?: string;
  /** `$0`, and the name in the shell's own diagnostics. */
  private readonly name: string;

  constructor(options: ShellOptions = {}) {
    this.execBin = options.execBin;
    this.execSh = options.execSh;
    // A namespace follows links (ADR-0596); an injected raw store would answer `ELINK`.
    this.fileSystem = options.fileSystem && linkView(options.fileSystem);
    this.mutationGuard = options.mutationGuard;
    this.assertPortablePaths = options.assertPortablePaths;
    this.assertCommand = options.assertCommand;
    this.allowBackground = options.allowBackground ?? true;
    this.processes = options.processes ?? ownProcesses();
    this.oneProcess = options.oneProcess ?? false;
    this.binSh = options.binSh ?? false;
    this.shName = options.shName;
    this.name = options.shName ?? 'bash';
    const env = options.env ?? {};
    const vars = Object.entries(this.vars(env));
    const exported = Object.keys(env);
    const cwd = normalizePath(options.cwd ?? '/');
    const { params, options: flags = [] } = options.sh ?? {};
    const on = Object.fromEntries([...flags].map((flag) => [flag, true]));
    // Every shell sets its own `IFS`, whatever the environment holds; a program (`env`) has that one.
    const own = options.program
      ? vars
      : ([['PS4', '+ '], ...vars, ['IFS', ' \t\n']] as [string, string][]);
    const typed = !options.program && this.shName === undefined;
    // A terminal's `exit` leaves its jobs running.
    const jobs = new Jobs();
    this.start = () => {
      const state = new State(new Map(own), new Set(exported), cwd, params, jobs);
      Object.assign(state, on);
      return typed ? state.keep(options.uid) : state;
    };
    this.state = this.start();
    this.commandResolver = new CommandResolver(
      this.commands,
      () => this.activeFileSystem(),
      this.binSh,
    );
    const builtins = builtinCommands(
      {
        move: (path, ctx) => {
          const state = this.states.get(ctx) ?? this.state;
          state.vars.set('OLDPWD', state.vars.get('PWD') ?? state.cwd).set('PWD', path);
          state.cwd = path;
        },
        home: (ctx) => ctx.env.HOME ?? this.states.get(ctx)?.vars.get('HOME'),
        previous: (ctx) => ctx.env.OLDPWD ?? this.states.get(ctx)?.vars.get('OLDPWD'),
      },
      this.shName === undefined,
      // `which` projects the same live result used by execution and discovery.
      (n, ctx) =>
        options.program
          ? this.commandResolver.resolveProgram(n, ctx.cwd, { PATH: DEFAULT_PATH, ...ctx.env })
          : this.commandResolver.resolve(n, ctx.cwd, this.vars(ctx.env)),
      // `help` is a synopsis of the registered registry, not installed bins.
      () => this.registeredCommandNames(),
    );
    for (const [name, cmd] of Object.entries(builtins)) this.commands.set(name, cmd);
    const programs = {
      host: (name: string) => this.customCommands.get(name),
      shell: (name: string) => this.commands.get(name),
      fileSystem: () => this.activeFileSystem(),
      execBin: this.execBin,
      execSh: this.execSh,
      assertCommand: this.assertCommand,
    };
    this.commands
      .set('env', envCmd(programs))
      .set('find', findCmd(programs))
      .set('xargs', xargsCmd(programs, this.oneProcess))
      .set(
        'sh',
        shCmd(
          this.execSh,
          () => this.activeFileSystem(),
          (line, sh, ctx) => this.runShLine(line, sh, ctx),
        ),
      );
    if (!options.externalNpx)
      this.commands.set(
        'npx',
        npx(
          (name, cwd) => this.commandResolver.resolveBin(name, cwd),
          this.execBin,
          this.assertCommand,
        ),
      );
  }

  get cwd(): string {
    return this.state.cwd;
  }

  private activeFileSystem(): FsSync {
    return this.fileSystem ?? syncMirror();
  }

  /** `/bin/sh` (a `sh -c` line too) gives an unset `PATH` its default, not exported. */
  private vars(env: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
    if ((!this.binSh && this.shName === undefined) || env.PATH !== undefined) return env;
    return { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', ...env };
  }

  envSnapshot(): Record<string, string> {
    return this.state.env();
  }

  registerCommand(name: string, cmd: ShellCommand): void {
    this.commands.set(name, cmd);
    this.customCommands.set(name, cmd);
  }

  hasCommand(name: string): boolean {
    return (
      this.state.functions.has(name) ||
      isLineBuiltin(name, this.shName === undefined) ||
      this.commandResolver.resolve(name, this.cwd, searchOn(this.state.vars.get('PATH'))).kind !==
        'miss'
    );
  }

  commandNames(): readonly string[] {
    const names = this.commandResolver.names(this.cwd, this.state.vars.get('PATH'));
    return [...new Set([...names, ...this.state.functions.keys(), ...JOB_COMMAND_NAMES])].sort();
  }

  complete(line: string, cursor: number): ShellCompletionResult | null {
    return createShellCompleter({
      mode: () => 'dev',
      commandNames: () => this.commandNames(),
      cwd: () => this.cwd,
      readdirSync: (path) => this.activeFileSystem().readdirSync(path),
    })(line, cursor);
  }

  private registeredCommandNames(): readonly string[] {
    return [...this.commands.keys(), ...JOB_COMMAND_NAMES].sort();
  }

  async dispose(): Promise<void> {
    const jobs = [...this.running];
    for (const [controller] of jobs) controller.abort();
    await Promise.all(jobs.map(([, done]) => done));
  }

  /**
   * Execute one shell input: a line, or several with their heredocs. What the shell lacks and what
   * is no syntax throws before anything runs.
   *
   * @param line   the raw input as typed at the terminal
   * @param options per-call hooks (`onChunk` for live streaming — see {@link RunOptions})
   * @returns exit code of the last executed command plus captured stdout/stderr
   */
  async run(line: string, options: RunOptions = {}): Promise<RunResult> {
    const { state } = this;
    const display = new Display(options);
    const ended = (exit: ProcessExit, exitCode = shellCommandExitCode(exit)): RunResult => {
      if (this.interactive(options)) tell(this.state.jobs, (text) => display.write(text, 'stderr'));
      display.flush();
      return { exitCode, exit, stdout: display.stdout, stderr: display.stderr };
    };
    let parsed: ReturnType<typeof parseLine>;
    try {
      parsed = this.parse({ text: line });
    } catch (error) {
      state.status = error instanceof NotImplementedError ? 1 : 2;
      throw error;
    }
    if (parsed.program.length === 0) return ended({ code: 0, signal: null });
    // A run cancelled before dispatch starts NOTHING, a background job included.
    if (options.signal?.aborted) return ended({ code: null, signal: 'SIGINT' });

    // Per-run cancellation (ADR-0089): the host signal forwards into an
    // internal controller whose `signal` each command observes via `ctx.signal`.
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    options.signal?.addEventListener('abort', forwardAbort, { once: true });
    const abort = abortRace(controller.signal);
    const scope: Scope = {
      options,
      display,
      signal: controller.signal,
      race: abort.race,
    };
    for (const warning of parsed.warnings) display.write(`${this.name}: ${warning}\n`, 'stderr');
    try {
      const fds = rootFds(display, options);
      await new Runner(this.host(scope), fds, { text: line }).list(
        parsed.program,
        state,
        fds,
        true,
      );
      return ended(state.ended);
    } catch (error) {
      if (error instanceof Exit || error instanceof Return) {
        state.status = error.code & 255;
        if (error instanceof Exit && error.ends) this.state = this.start();
        return ended(state.exit);
      }
      if (error instanceof Interrupted) {
        state.status = SIGINT_EXIT;
        return ended(error.exit, SIGINT_EXIT);
      }
      display.flush();
      state.status = 1;
      // Else every later line is refused, `set +x` too.
      if (error instanceof NotImplementedError && refusedPrompts.has(error)) state.xtrace = false;
      throw error;
    } finally {
      abort.cleanup();
      options.signal?.removeEventListener('abort', forwardAbort);
    }
  }

  private parse({ text, file }: Source): ReturnType<typeof parseLine> {
    return parseLine(text, { ...this.syntax, file });
  }
  private get syntax(): LineOptions {
    const dialect = this.shName === undefined ? 'bash' : 'sh';
    return { dialect, background: this.allowBackground };
  }

  /** What `name` is to this command. */
  private find(
    name: string,
    { state, search, standard }: Pick<Call, 'state' | 'search' | 'standard'>,
  ): CommandResolution {
    const found = this.commandResolver.resolve(name, state.cwd, searchOn(search));
    const own = standard && found.kind === 'file' && found.source === 'bin';
    return own ? { kind: 'miss', reason: 'bare' } : found;
  }

  private host(scope: Scope): RunnerHost {
    const { signal, race } = scope;
    return {
      dialect: this.shName === undefined ? 'bash' : 'sh',
      name: this.name,
      parse: (source) => this.parse(source),
      parsePrompt: (text) => parsePrompt(text, this.syntax),
      fs: this.activeFileSystem(),
      ...(this.mutationGuard ? { guard: this.mutationGuard } : {}),
      special: (name) => SPECIAL.has(name),
      check: (name, args) => this.assertCommand?.(name, args),
      run: (call) => this.execute(call, scope),
      runsOwn: (call) => {
        const { name } = call;
        const found = this.find(name, call);
        // A link can lead to another program.
        const own = found.kind === 'registered' && found.command === this.commands.get(name);
        return own && !this.customCommands.has(name);
      },
      background: (job, state, fds, main, source) =>
        this.startJob(job, state, fds, main, source, scope),
      wait: async (jobs) => {
        if ((await race(Promise.all(jobs))) === ABORTED) throw new Interrupted();
      },
      checkpoint: () => {
        if (signal.aborted) throw new Interrupted();
      },
    };
  }

  private startJob(
    { body, text }: Extract<Command, { kind: 'background' }>,
    state: State,
    fds: Fds,
    main: boolean,
    source: Source,
    { options, display, job }: Scope,
  ): void {
    const controller = new AbortController();
    let diedOf: SignalName | undefined;
    const own = state.clone();
    const lone = body.length === 1 && body[0]!.stages.length === 1 ? body[0]!.stages[0] : undefined;
    own.shed('job', lone);
    // As a pipeline's stage: `break` knows no loop outside it.
    if (this.shName === undefined && lone?.kind !== 'simple') own.loops = 0;
    if (body.length === 1) own.inner = state.inner;
    own.alone = lone !== undefined;
    const process = this.processes.start(
      (lone?.kind === 'simple' && programOf(lone.words, state.functions)) || this.name,
      job?.pid ?? options.process,
      (signal) => {
        diedOf = signal;
        controller.abort();
      },
    );
    // A job never reads the terminal: its stdin is /dev/null.
    const jobFds = new Map(fds).set(0, NULL_FD);
    const abort = abortRace(controller.signal);
    const scope: Scope = {
      options: { ...options, awaitAbortSettlement: true },
      display,
      signal: controller.signal,
      race: abort.race,
      job: { pid: process.pid, state: own, lone: lone?.kind === 'simple' ? own.depth : undefined },
    };
    // It holds the pipes it was given, to its end or until its lone command redirected them away.
    const holds = new Map<Fd, () => void>();
    for (const fd of new Set(jobFds.values()))
      fd.held?.push(new Promise((resolve) => holds.set(fd, resolve)));
    const letGo = (kept: readonly Fd[] = []): void => {
      for (const [fd, release] of holds) if (!kept.includes(fd)) release();
    };
    const host: RunnerHost = {
      ...this.host(scope),
      redirected: (redirects, made) => {
        if (redirects === lone?.redirects) letGo([...made.values()]);
      },
    };
    const done = new Runner(host, jobFds, source)
      .list(body, own, jobFds, false)
      .then(
        (): ProcessExit => own.ended,
        (error: unknown): ProcessExit => {
          if (error instanceof Exit || error instanceof Return)
            return { code: error.code & 255, signal: null };
          if (error instanceof Jump) return own.ended;
          if (error instanceof Interrupted) return error.exit;
          writerOf(jobFds, 2).write(`${text}: ${(error as Error).message}\n`);
          return { code: 1, signal: null };
        },
      )
      .then((exit) => {
        abort.cleanup();
        entry.exit = diedOf === undefined ? exit : { code: null, signal: diedOf };
        this.running.delete(controller);
        process.close();
        letGo();
        display.flush();
      });
    const entry: Job = { pid: process.pid, command: text, done };
    this.running.set(controller, done);
    const id = state.jobs.add(entry, this.shName === undefined);
    if (main && this.interactive(options)) display.write(`[${id}] ${process.pid}\n`, 'stderr');
  }

  /** `sh -c <line>`: a fresh shell with the command's cwd, env and stdio. */
  private async runShLine(line: string, sh: ShLine, ctx: CommandContext): Promise<ProcessExit> {
    const shell = this.fork(ctx.cwd, { ...ctx.env }, sh.zero ?? ctx.argv0 ?? 'sh', sh);
    try {
      // The line runs on this command's terminal: its cancel, TTY and size.
      const result = await shell.run(line, {
        onOutput: (bytes, stream) => (stream === 'stdout' ? ctx.stdout : ctx.stderr).write(bytes),
        signal: ctx.signal,
        isTTY: ctx.isTTY,
        stderrIsTTY: ctx.stderrIsTTY,
        cols: ctx.cols,
        rows: ctx.rows,
        stdin: ctx.stdin,
        ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
        terminal: ctx.terminal,
        ...(ctx.process ? { process: ctx.process.pid } : {}),
        hostRun: ctx.hostRun,
        awaitAbortSettlement: true,
      });
      return result.exit;
    } finally {
      await shell.dispose();
    }
  }

  private fork(cwd: string, env: Record<string, string>, shName: string, sh: ShLine): Shell {
    const shell = new Shell({
      shName,
      sh,
      cwd,
      env,
      execBin: this.execBin,
      execSh: this.execSh,
      fileSystem: this.fileSystem,
      mutationGuard: this.mutationGuard,
      assertPortablePaths: this.assertPortablePaths,
      assertCommand: this.assertCommand,
      allowBackground: this.allowBackground,
      processes: this.processes,
      oneProcess: this.oneProcess,
      binSh: this.binSh,
      externalNpx: !this.commands.has('npx'),
    });
    for (const [name, command] of this.customCommands) shell.registerCommand(name, command);
    return shell;
  }

  /** As bash's: its input is the terminal. */
  private interactive({ terminalInput }: RunOptions): boolean {
    return terminalInput !== undefined && this.shName === undefined;
  }

  /** Find and run one command; its status, or its process's exact exit. */
  private async execute(call: Call, scope: Scope): Promise<ShellCommandResult> {
    const { name: cmd, state, fds } = call;
    const args = [...call.args];
    const bash = this.shName === undefined;
    const builtin = lineBuiltin(cmd, bash);
    if (builtin) {
      const missing = missingOption(cmd, args, bash);
      if (missing)
        throw new NotImplementedError(
          'shell.builtin-option',
          `\`${missing}\`: this use of a shell builtin is not implemented yet`,
        );
      const host = this.builtinHost(scope, bash, state);
      // dash: a special builtin's own assignments stay.
      if (!bash && SPECIAL.has(cmd)) return builtin(call, host);
      return state.lend(call.assigned, () => builtin(call, host));
    }
    const { options, signal, job } = scope;
    const pid = job?.pid ?? options.process;
    // A program of a function, `eval` or a sourced file: not the last thing its process does.
    const replace = state === job?.state && state.depth === job.lone;
    const process = pid === undefined ? {} : { process: { pid, replace } };
    const stdin = fds.get(0);
    const stdout = fds.get(1);
    const stderr = writerOf(fds, 2);
    // A redirected or piped sink is never a TTY (ADR-0089): `ls --color=auto > f` writes no SGR.
    const isTTY = stdout?.tty === true;
    const terminal = isTTY ? options.terminal : undefined;
    const ctx: CommandContext = {
      cwd: state.cwd,
      argv0: cmd,
      env: call.env,
      stdout: writerOf(fds, 1),
      stderr,
      isTTY,
      stderrIsTTY: fds.get(2)?.tty === true,
      ...(stdout?.sink ? { stdoutIsFile: true } : {}),
      get cols() {
        return terminal?.current().cols ?? options.cols;
      },
      get rows() {
        return terminal?.current().rows ?? options.rows;
      },
      terminal,
      stdin: stdin?.reader,
      ...(options.terminalInput && stdin?.tty ? { terminalInput: options.terminalInput } : {}),
      signal,
      ...process,
      hostRun: options.hostRun,
      fileSystem: this.fileSystem,
      mutationGuard: this.mutationGuard,
      assertPortablePaths: this.assertPortablePaths,
    };
    this.states.set(ctx, state);
    const handler = this.resolve(call, stderr);
    if (typeof handler === 'number') return handler;

    try {
      const running = handler(args, ctx);
      const raced = await scope.race(running);
      if (raced !== ABORTED) {
        // Validate rich exits while command errors still use the shell's clean
        // diagnostic path rather than leaking a host stack.
        shellCommandExitCode(raced);
        return raced;
      }
      if (!options.awaitAbortSettlement) {
        // Prompt-abort hosts detach from a non-cooperative handler; supervise
        // physical children with awaitAbortSettlement instead.
        void running.then(undefined, () => {});
        throw new Interrupted();
      }
      const settled = await running;
      shellCommandExitCode(settled);
      throw new Interrupted(typeof settled === 'number' ? undefined : settled);
    } catch (err) {
      if (err instanceof Interrupted) throw err;
      if (isShellCommandLifecycleFailure(err)) throw err;
      // Clean shell diagnostic — never dump a JS stack trace to the terminal.
      // Commands throw NotImplementedError for unsupported flags/features; its
      // message ("Not implemented: shell.X.flag (…)") is the right altitude.
      stderr.write(`${cmd}: ${(err as Error).message}\n`);
      return 1;
    }
  }

  private builtinHost(scope: Scope, bash: boolean, state: State): BuiltinHost {
    return {
      bash,
      fs: this.activeFileSystem(),
      signal: scope.signal,
      processes: this.processes,
      notices: state === this.state && this.interactive(scope.options),
      wait: async (work) => {
        const result = await scope.race(work);
        // A reader withdrawn by Ctrl+C reads as the end of its input.
        if (result === ABORTED || scope.signal.aborted) throw new Interrupted();
        return result;
      },
      run: (call) => {
        this.assertCommand?.(call.name, call.args);
        return this.execute(call, scope);
      },
      find: (name, call) => {
        if (isLineBuiltin(name, bash) || isMissingBuiltin(name, bash)) return name;
        if (call.state.functions.has(name)) return name;
        if (bash ? RESERVED_WORDS.has(name) : KEYWORDS.has(name)) return name;
        const resolution = this.find(name, call);
        if (resolution.kind === 'miss') return undefined;
        return resolution.kind === 'file' ? resolution.spelled : name;
      },
      program: (path) =>
        this.find(path, { state: this.state, search: undefined }).kind === 'registered',
    };
  }

  /** What runs `cmd`, or the status of there being nothing, its diagnostic written. */
  private resolve(call: Call, stderr: Writer): ShellCommand | number {
    const { name: cmd, state } = call;
    const failed = (status: number, message: string): number => {
      stderr.write(`${call.where}${message}`);
      return status;
    };
    const resolution = this.find(cmd, call);
    if (resolution.kind === 'registered') return resolution.command;
    if (resolution.kind === 'miss') {
      switch (resolution.reason) {
        case 'missing-path':
          return failed(127, `${cmd}: No such file or directory\n`);
        case 'not-directory':
          return failed(126, `${cmd}: Not a directory\n`);
        case 'directory':
          return failed(126, `${cmd}: is a directory\n`);
      }
      if (isMissingBuiltin(cmd, this.shName === undefined))
        throw new NotImplementedError('shell.builtin', cmd);
      // A recognized package manager → a directed npm nudge INSTEAD of the
      // generic miss + a wrong `Did you mean 'npm'?`.
      const nudge = packageManagerNudge(cmd);
      if (nudge) return failed(127, nudge);
      const suggestion = suggestCommandName(cmd, this.commandResolver.names(state.cwd));
      const hint = suggestion ? `Did you mean '${suggestion}'?\n` : '';
      return failed(127, `${cmd}: command not found\n${hint}`);
    }
    const { execBin } = this;
    if (!execBin) {
      const at = resolution.path;
      return failed(126, `${cmd}: cannot execute ${at}: no Node executor configured\n`);
    }
    // VFS programs share the normal handler path, inheriting SIGINT and
    // redirect behavior. File resolutions always carry a normalized absolute.
    return (args, ctx) =>
      runFile(
        this.activeFileSystem(),
        execBin,
        this.execSh,
        this.commands.get('node'),
        cmd,
        resolution,
        args,
        ctx,
        !this.commands.has('npx'),
      );
  }
}

/** dash's special builtins (a line's): their assignments stay, a failed redirect ends the shell. */
const SPECIAL = new Set(
  '. : break continue eval exit export local return set shift unset'.split(' '),
);

const searchOn = (path: string | undefined): Record<string, string> =>
  path === undefined ? {} : { PATH: path };

/** The run's own descriptors: its input and the display. */
function rootFds(display: Display, options: RunOptions): Fds {
  const onTerminal = options.isTTY === true;
  const reads = options.terminalInput !== undefined;
  return new Map([
    ...(options.stdin ? [[0, { reader: options.stdin, tty: reads }] as const] : []),
    [1, { writer: display.writer('stdout'), tty: onTerminal }] as const,
    [2, { writer: display.writer('stderr'), tty: options.stderrIsTTY ?? (onTerminal || reads) }],
  ]);
}
