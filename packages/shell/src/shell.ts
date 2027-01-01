/**
 * The typed line's and `sh -c` line's shell: state across lines, how a command is found and run,
 * jobs, cancellation. The syntax tree is script-syntax.ts, its execution runner.ts.
 */

import { NotImplementedError, type SignalName, shellCommandExitCode } from '@riftydev/io';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { linkView, normalizePath, syncMirror } from '@riftydev/vfs/internal';
import { ABORTED, type AbortRace, abortRace } from './abort-race.ts';
import { syntaxTold } from './bash-login.ts';
import { loginProfiles, shellLevel } from './bash-program.ts';
import { missingOption } from './builtin-options.ts';
import type { BuiltinHost, Call, RunnerHost } from './builtin.ts';
import { builtinCommands } from './builtins.ts';
import { reportMiss } from './command-miss.ts';
import {
  BUILTIN_ONLY,
  DASH_SH_BUILTINS,
  JOB_COMMAND_NAMES,
  SPECIAL,
  isLineBuiltin,
  isMissingBuiltin,
} from './command-names.ts';
import { type CommandResolution, CommandResolver } from './command-resolver.ts';
import { syncVfs } from './commands/_sync-vfs.ts';
import { envCmd } from './commands/env.ts';
import { findCmd } from './commands/find.ts';
import { git } from './commands/git.ts';
import { killCmd, pgrepCmd } from './commands/procps.ts';
import { bashCmd, shCmd, shFileHere } from './commands/sh.ts';
import { timeoutCmd } from './commands/timeout.ts';
import { xargsCmd } from './commands/xargs.ts';
import { Replaced } from './exec-commands.ts';
import { type Admitted, DEFAULT_PATH, lacksInterpreter } from './executable-file.ts';
import {
  Display,
  type Fds,
  type MovedFds,
  NULL_FD,
  hold,
  movedFds,
  outputsOf,
  redirected,
  rootFds,
  untilClosed,
  untouched,
  writerOf,
} from './fds.ts';
import { markOwnExec, runShellProcess } from './foreground-sh.ts';
import { interruptible } from './interruptible.ts';
import { tell } from './job-builtins.ts';
import { type Job, Jobs, programOf } from './jobs.ts';
import { type ShellCompletionResult, createShellCompleter } from './language-service.ts';
import { isShellCommandLifecycleFailure } from './lifecycle-error.ts';
import { lineBuiltin } from './line-builtins.ts';
import { type JobProcess, type ShellProcesses, ownProcesses } from './processes.ts';
import { programDirName } from './program-dirs.ts';
import { Runner } from './runner.ts';
import {
  DASH_KEYWORDS,
  type LineOptions,
  RESERVED_WORDS,
  parseLine,
  parsePrompt,
} from './script-syntax.ts';
import type { Command, Source } from './script-tree.ts';
import { runFile } from './sh-file.ts';
import type { ShLine } from './sh-invocation.ts';
import type { BinExecutor, ShellOptions } from './shell-options.ts';
import { Exit, Interrupted, State, endOf, inherited } from './shell-state.ts';
import { intOf, interruptibleCommand } from './traps.ts';
import type {
  CommandContext,
  ProcessExit,
  RunOptions,
  ShellCommand,
  ShellCommandResult,
} from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';
import { refusedPrompts } from './xtrace.ts';

export { ownProcesses };
export type { BinExecutor, ShellOptions } from './shell-options.ts';

export interface RunResult {
  exitCode: number;
  /** Exact final executed command exit (ADR-0257). */
  exit: ProcessExit;
  stdout: string;
  stderr: string;
}

/** One run of a line, or of a job it started. */
export interface Scope {
  readonly options: RunOptions;
  readonly display: Display;
  readonly signal: AbortSignal;
  readonly race: AbortRace['race'];
  /** The job this is; `lone`: the call depth of its only command, which is all of its process. */
  readonly job?: { readonly process: JobProcess; readonly state: State; readonly lone?: number };
}

/** Exit code for a command interrupted by SIGINT (128 + SIGINT(2)). */
const SIGINT_EXIT = 130;

export class Shell {
  private state: State;
  /** The shell as it started: what `exit` returns the terminal to. */
  private readonly start: () => State;
  /** What `exec` redirected in the lines before. */
  private moved: MovedFds = new Map();
  /** The (sub)shell each command runs in: `cd` moves that one. */
  private readonly states = new WeakMap<CommandContext, State>();
  private readonly commands: Map<string, ShellCommand> = new Map();
  private readonly customCommands: Map<string, ShellCommand> = new Map();
  private readonly commandResolver: CommandResolver;
  /** Every job that runs, a subshell's too. */
  private readonly running = new Map<AbortController, Promise<void>>();
  private readonly processes: ShellProcesses;
  private readonly execBin?: BinExecutor;
  private readonly execSh: BinExecutor;
  /** Set by the host. */
  private readonly shProcess?: BinExecutor;
  private readonly fileSystem?: FsSync;
  private readonly mutationGuard?: VfsMutationGuard;
  private readonly assertPortablePaths?: (absolutePaths: readonly string[]) => void;
  private readonly assertCommand?: ShellOptions['assertCommand'];
  private readonly npxOptions: Pick<ShellOptions, 'npxPackages' | 'npxContext'>;
  private readonly allowBackground: boolean;
  private readonly oneProcess: boolean;
  private readonly binSh: boolean;
  private readonly program: boolean;
  private readonly bash: boolean;
  private readonly bashStart: ShLine['bash'];
  private readonly typed: boolean;
  private readonly uid?: number;
  private readonly process: boolean;
  /** `$0`, and the name in the shell's own diagnostics. */
  private readonly name: string;

  constructor(options: ShellOptions = {}) {
    this.execBin = options.execBin;
    // A namespace follows links (ADR-0596); an injected raw store would answer `ELINK`.
    this.fileSystem = options.fileSystem && linkView(options.fileSystem);
    const runLine: Shell['runShLine'] = (line, sh, ctx) => this.runShLine(line, sh, ctx);
    this.shProcess = options.execSh;
    this.execSh = options.execSh ?? shFileHere(() => this.activeFileSystem(), runLine);
    this.mutationGuard = options.mutationGuard;
    this.assertPortablePaths = options.assertPortablePaths;
    this.assertCommand = options.assertCommand;
    this.npxOptions = { npxPackages: options.npxPackages, npxContext: options.npxContext };
    this.allowBackground = options.allowBackground ?? true;
    this.processes = options.processes ?? ownProcesses();
    this.oneProcess = options.oneProcess ?? false;
    this.binSh = options.binSh ?? false;
    this.program = options.program ?? false;
    this.typed = options.shName === undefined;
    this.bashStart = options.sh?.bash;
    this.uid = options.uid;
    this.bash = this.typed || !!this.bashStart;
    this.process = options.process ?? false;
    this.name = options.shName ?? 'bash';
    const given = { env: options.env ?? {}, cwd: normalizePath(options.cwd ?? '/') };
    const { env, cwd, exported } = this.program
      ? { ...given, exported: Object.keys(given.env) }
      : inherited(given, this.bash, () => this.activeFileSystem());
    const vars = Object.entries(this.vars(env));
    const { params, options: flags = [], deaf = false } = options.sh ?? {};
    const bash = this.bashStart;
    const on = { ...Object.fromEntries([...flags].map((flag) => [flag, true])), deaf, bash };
    // Every shell sets its own `IFS`, whatever the environment holds; a program (`env`) has that one.
    const own = options.program
      ? vars
      : ([['PS4', '+ '], ...vars, ['IFS', ' \t\n']] as [string, string][]);
    if (this.bashStart) {
      own.push(
        ['BASH', this.bashStart.path],
        ['BASH_VERSION', '5.3.9(1)-release'],
        ['OPTIND', '1'],
        ['SHLVL', shellLevel(env.SHLVL)],
      );
      exported.push('SHLVL');
    }
    // A terminal's `exit` leaves its jobs running.
    const jobs = new Jobs();
    this.start = () => {
      const state = new State(new Map(own), new Set(exported), cwd, params, jobs);
      Object.assign(state, on);
      return this.bash && !this.program ? state.keep(options.uid) : state;
    };
    this.state = this.start();
    this.commandResolver = new CommandResolver(
      this.commands,
      () => this.activeFileSystem(),
      this.binSh,
      !!this.bashStart,
    );
    const builtins = builtinCommands(
      {
        move: (path, ctx) => {
          const state = this.states.get(ctx) ?? this.state;
          state.move(path, this.bash);
        },
        home: (ctx) => ctx.env.HOME ?? this.states.get(ctx)?.vars.get('HOME'),
        previous: (ctx) => ctx.env.OLDPWD ?? this.states.get(ctx)?.vars.get('OLDPWD'),
      },
      this.bash,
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
      .set('bash', bashCmd(runLine))
      .set('git', (args, ctx) => git(args, ctx, programs))
      .set('env', envCmd(programs))
      .set('timeout', timeoutCmd(programs))
      .set('find', findCmd(programs))
      .set('xargs', xargsCmd(programs, this.oneProcess))
      .set('kill', killCmd(this.processes))
      .set('pgrep', pgrepCmd('pgrep', this.processes))
      .set('pkill', pgrepCmd('pkill', this.processes))
      .set(
        'sh',
        shCmd(this.execSh, () => this.activeFileSystem(), runLine),
      );
    if (!options.externalNpx)
      this.commands.set('npx', async (args, ctx) => {
        const { npx } = await import('./commands/npx.ts');
        return npx(
          (name, cwd) => this.commandResolver.resolveBin(name, cwd),
          () => this.activeFileSystem(),
          () => syncVfs(this.activeFileSystem()),
          (given) => inherited(given, false, () => this.activeFileSystem()),
          (...run) => this.runFile(...run),
          this.assertCommand,
          { ...this.npxOptions, oneProcess: this.oneProcess, execBin: this.execBin },
        )(args, ctx);
      });
  }

  get cwd(): string {
    return this.state.cwd;
  }

  private activeFileSystem(): FsSync {
    return this.fileSystem ?? syncMirror();
  }

  /** `/bin/sh` (a `sh -c` line too) gives an unset `PATH` its default, not exported. */
  private vars(env: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
    if ((!this.binSh && this.typed) || env.PATH !== undefined) return env;
    return { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', ...env };
  }

  /** What a terminal keeps of its session; where it is it keeps by itself. */
  envSnapshot(): Record<string, string> {
    const { PWD, ...own } = this.state.env();
    return own;
  }

  /** The (sub)shell that runs, for a sh its command starts in this realm. */
  get around(): Pick<State, 'ignoresInt' | 'carry'> {
    return this.state.leaf;
  }

  registerCommand(name: string, cmd: ShellCommand): void {
    this.commands.set(name, cmd);
    this.customCommands.set(name, cmd);
  }

  hasCommand(name: string): boolean {
    return (
      this.state.functions.has(name) ||
      isLineBuiltin(name, this.bash) ||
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
   * Execute one shell input: a line, or several with their heredocs, after a login bash's profiles.
   * What the shell lacks and what is no syntax, in any of them, is told before anything runs; in a
   * login bash's file, which it opens after the profiles, before the file runs.
   *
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
    const profiles = [];
    const syntax = this.syntax;
    const input = { text: line, file: this.bashStart?.file };
    let source: Source = this.bashStart ? input : { text: line, file: options.file };
    try {
      if (this.bashStart?.login) {
        for (const profile of loginProfiles(this.activeFileSystem(), state.get('HOME'))) {
          source = profile;
          profiles.push({
            source,
            parsed: parseLine(source.text, { ...syntax, file: source.file }),
          });
        }
        source = input;
      }
      parsed = parseLine(source.text, { ...syntax, file: source.file });
    } catch (error) {
      state.status = error instanceof NotImplementedError ? 1 : 2;
      if (this.typed || !(error instanceof ScriptSyntaxError)) throw error;
      if (this.bashStart)
        display.write(syntaxTold(error, source, source.file ?? `${this.name}: -c`), 'stderr');
      else display.write(`${this.name}: ${error.line}: ${error.message}\n`, 'stderr');
      return ended(state.exit);
    }
    if (parsed.program.length === 0 && !profiles.length && !this.bashStart?.opens)
      return ended({ code: 0, signal: null });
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
      state.pid = () => options.process ?? this.processes.rootPid?.() ?? 1;
      state.waits = !!this.bashStart || (options.last === true && this.bash);
      state.hear(intOf(options, this.bash));
      const root = rootFds(display, options);
      const fds = redirected(root, this.moved);
      try {
        await new Runner(this.host(scope, syntax), fds, input).run(
          parsed.program,
          state,
          fds,
          true,
          profiles,
        );
      } finally {
        this.moved = movedFds(root, fds);
      }
      // The program a signal ended was sh's child: sh itself ends with a status.
      const code = shellCommandExitCode(state.ended);
      return ended(this.typed ? state.ended : { code, signal: null });
    } catch (error) {
      const end = endOf(error, state);
      if (end) {
        state.exit = end;
        if (error instanceof Exit && error.ends) {
          this.state = this.start();
          this.moved = new Map();
        }
        return ended(end);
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
      state.hear(undefined);
      abort.cleanup();
      options.signal?.removeEventListener('abort', forwardAbort);
    }
  }

  private parse({ text, file }: Source, syntax = this.syntax): ReturnType<typeof parseLine> {
    return parseLine(text, { ...syntax, file });
  }
  private get syntax(): LineOptions {
    const dialect = this.bash ? 'bash' : 'sh';
    return {
      dialect,
      background: this.allowBackground,
      bashProgram: this.bashStart && {
        locale: this.bashStart.locale,
        known: new Set(this.state.vars.keys()),
      },
    };
  }

  /** What `name` is to this command. */
  private find(
    name: string,
    { state, search, standard }: Pick<Call, 'state' | 'search' | 'standard'>,
    exec = false,
  ): CommandResolution {
    const found = this.commandResolver.resolve(name, state.cwd, searchOn(search), exec);
    const own = standard && found.kind === 'file' && found.source === 'bin';
    return own ? { kind: 'miss', reason: 'bare' } : found;
  }

  private host(scope: Scope, syntax?: LineOptions): RunnerHost {
    const { signal, race } = scope;
    const opens = this.bashStart?.opens;
    return {
      dialect: this.bash ? 'bash' : 'sh',
      name: this.name,
      parse: (source) => this.parse(source),
      parsePrompt: (text) => parsePrompt(text, this.syntax),
      fs: this.activeFileSystem(),
      ...(this.mutationGuard ? { guard: this.mutationGuard } : {}),
      special: (name) => SPECIAL.has(name),
      check: (name, args) => this.assertCommand?.(name, args),
      run: (call) =>
        interruptibleCommand(call, this.bash, scope, (inner) => this.execute(call, inner)),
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
      signal,
      last: !!this.bashStart || scope.options.last === true,
      bashProgram: !!this.bashStart,
      bashFile: !!(this.bashStart?.file ?? opens),
      opens: opens && { ...opens, parse: (source) => this.parse(source, syntax) },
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
    if (this.bash && lone?.kind !== 'simple') own.loops = 0;
    if (body.length === 1) own.inner = state.inner;
    own.alone = lone !== undefined;
    const process = this.processes.start(
      (lone?.kind === 'simple' && programOf(lone.words, state.functions)) || this.name,
      job?.process.pid ?? options.process,
      (signal) => {
        diedOf = signal;
        controller.abort();
      },
    );
    Object.assign(own, { listen: process.listenInt, top: own, self: own });
    // A job never reads the terminal: its stdin is /dev/null.
    const jobFds = new Map(fds).set(0, NULL_FD);
    const abort = abortRace(controller.signal);
    const scope: Scope = {
      options: { ...options, foreground: undefined, awaitAbortSettlement: true },
      display,
      signal: controller.signal,
      race: abort.race,
      job: { process, state: own, lone: lone?.kind === 'simple' ? own.depth : undefined },
    };
    // It holds the pipes it was given, to its end or until its lone command redirected them away.
    const letGo = hold(jobFds);
    const host: RunnerHost = {
      ...this.host(scope),
      redirected: (redirects, made) => {
        if (redirects === lone?.redirects) letGo([...made.values()]);
      },
    };
    const done = new Runner(host, jobFds, source)
      .run(body, own, jobFds, false)
      .then(
        (): ProcessExit => own.ended,
        (error: unknown): ProcessExit => {
          const end = error instanceof Interrupted ? error.exit : endOf(error, own);
          if (end) return end;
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
    const id = state.jobs.add(entry, this.bash);
    if (main && this.interactive(options)) display.write(`[${id}] ${process.pid}\n`, 'stderr');
  }

  /** `sh -c <line>`: a fresh shell with the command's cwd, env and stdio. */
  private async runShLine(line: string, sh: ShLine, ctx: CommandContext): Promise<ProcessExit> {
    const shell = this.fork(ctx.cwd, { ...ctx.env }, sh.zero ?? ctx.argv0 ?? 'sh', sh);
    ctx.lendOutput?.();
    try {
      return await runShellProcess(
        ctx,
        this.processes,
        shell,
        shell.state,
        line,
        this.states.get(ctx) ?? this.state.leaf,
      );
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
      execSh: this.shProcess,
      fileSystem: this.fileSystem,
      mutationGuard: this.mutationGuard,
      assertPortablePaths: this.assertPortablePaths,
      assertCommand: this.assertCommand,
      uid: this.uid,
      allowBackground: this.allowBackground,
      processes: this.processes,
      oneProcess: this.oneProcess,
      binSh: true,
      externalNpx: !this.commands.has('npx'),
      ...this.npxOptions,
    });
    for (const [name, command] of this.customCommands) shell.registerCommand(name, command);
    return shell;
  }

  /** As bash's: its input is the terminal. */
  private interactive({ terminalInput }: RunOptions): boolean {
    return terminalInput !== undefined && this.typed;
  }

  /** Find and run one command; its status, or its process's exact exit. */
  private async execute(call: Call, scope: Scope, exec = false): Promise<ShellCommandResult> {
    const { name: cmd, state, fds } = call;
    const args = [...call.args];
    const bash = this.bash;
    // The `exec` child-commands.ts puts before `env` and `timeout` is the one builtin of a program.
    const program = exec ? !TEST.has(cmd) : this.program && cmd !== 'exec';
    const builtin = program ? undefined : lineBuiltin(cmd, bash);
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
    // A program of a function, `eval` or a sourced file: not the last thing its process does.
    const lone = this.program || (state === job?.state && state.depth === job.lone);
    const pid = job?.process.pid ?? options.process;
    const process = pid === undefined ? {} : { process: { pid, replace: lone } };
    const stdin = fds.get(0);
    const stdout = fds.get(1);
    const stderr = writerOf(fds, 2);
    // A redirected or piped sink is never a TTY (ADR-0089): `ls --color=auto > f` writes no SGR.
    const isTTY = stdout?.tty === true;
    const terminal = isTTY ? options.terminal : undefined;
    const { foreground } = options;
    // The shell itself, not a subshell, a stage or a job of it.
    const becomes = exec && !state.inner && !state.alone;
    let closed = false;
    let lent = false;
    const output = untilClosed(() => closed && !lent);
    const ctx: CommandContext = {
      cwd: state.cwd,
      argv0: cmd,
      ...(this.bashStart && cmd === 'cd' && { diagnosticPrefix: call.where }),
      env: call.env,
      stdout: output(writerOf(fds, 1)),
      stderr: output(stderr),
      lendOutput: () => {
        lent = true;
      },
      isTTY,
      stderrIsTTY: fds.get(2)?.tty === true,
      ...(becomes ? { replaces: this.process && untouched(fds) ? 'process' : 'place' } : {}),
      outputs: outputsOf(fds),
      get cols() {
        return terminal?.current().cols ?? options.cols;
      },
      get rows() {
        return terminal?.current().rows ?? options.rows;
      },
      terminal,
      stdin: stdin?.reader && interruptible(stdin.reader, signal),
      ...(options.terminalInput && stdin?.tty ? { terminalInput: options.terminalInput } : {}),
      signal,
      foreground: (becomes && foreground?.outer) || foreground,
      ...process,
      hostRun: options.hostRun,
      fileSystem: this.fileSystem,
      mutationGuard: this.mutationGuard,
      assertPortablePaths: this.assertPortablePaths,
    };
    this.states.set(ctx, state);
    if (becomes && state.top === state) markOwnExec(ctx, this);
    const handler = this.resolve(call, exec);
    if (typeof handler === 'number') return exec ? Exit.raise(handler) : handler;
    if (lone) job?.process.runs([cmd, ...args].join(' '));

    try {
      const running = handler(args, ctx);
      const raced = await scope.race(running);
      if (raced !== ABORTED) {
        // Validate rich exits while command errors still use the shell's clean
        // diagnostic path rather than leaking a host stack.
        shellCommandExitCode(raced);
        // An output hook can abort synchronously, before the race starts.
        closed = signal.aborted && !options.awaitAbortSettlement;
        return raced;
      }
      // abortRace already observes a detached handler's eventual rejection.
      if (!options.awaitAbortSettlement) throw new Interrupted();
      const settled = await running;
      shellCommandExitCode(settled);
      // A `sh` dies by the key itself; after `exec` it is the program.
      const died = typeof settled === 'number' || (!bash && !becomes && settled.signal === null);
      throw new Interrupted(died ? undefined : settled);
    } catch (err) {
      // A return, a supervised one after the abort too, can leave a report pending (npm durability).
      closed = !(err instanceof Interrupted && options.awaitAbortSettlement);
      if (err instanceof Interrupted || err instanceof Replaced) throw err;
      if (isShellCommandLifecycleFailure(err)) throw err;
      if (signal.aborted && err === signal.reason) throw new Interrupted();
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
      exec: (call) => {
        this.assertCommand?.(call.name, call.args);
        return interruptibleCommand(call, bash, scope, (inner) => this.execute(call, inner, true));
      },
      find: (name, call) => {
        if (
          bash
            ? isLineBuiltin(name, bash) || isMissingBuiltin(name, bash)
            : DASH_SH_BUILTINS.has(name)
        )
          return name;
        if (call.state.functions.has(name)) return name;
        if (bash ? RESERVED_WORDS.has(name) : DASH_KEYWORDS.has(name)) return name;
        const resolution = this.find(name, call);
        if (resolution.kind === 'miss') return undefined;
        // One it may not start: bash still names what `PATH` holds, dash what a path does.
        if (resolution.kind === 'file' && resolution.denied && bash === name.includes('/'))
          return undefined;
        return resolution.spelled ?? name;
      },
      program: (path) =>
        TEST.has(programDirName(path) ?? '') ||
        this.find(path, { state: this.state, search: undefined }).kind === 'registered',
    };
  }

  /** What runs `cmd`, or the status of there being nothing, its diagnostic written. */
  private resolve(call: Call, exec: boolean): ShellCommand | number {
    const { name: cmd, state } = call;
    const dash = !this.bash;
    const fs = this.activeFileSystem();
    const found = this.find(cmd, call, exec);
    // `cd`, `help`, `jobs` are the shell's alone.
    if (found.kind === 'registered' && !(exec && BUILTIN_ONLY.has(cmd))) {
      if (found.command === this.commands.get('bash'))
        return (args, ctx) => found.command(args, { ...ctx, executable: found.spelled ?? cmd });
      return found.command;
    }
    // To a dash a file whose interpreter is missing is not there.
    if (found.kind !== 'file' || (dash && (found.denied || lacksInterpreter(fs, found.path)))) {
      if (!exec && isMissingBuiltin(cmd, !dash))
        throw new NotImplementedError('shell.builtin', cmd);
      const denied = found.kind === 'file' && found.denied ? 'directory' : 'bare';
      const reason = found.kind === 'miss' ? found.reason : denied;
      return reportMiss(call, reason, dash, exec, () =>
        this.bashStart ? [] : this.commandResolver.names(state.cwd),
      );
    }
    // A VFS program is a handler as any (SIGINT, redirects); its path is a normalized absolute.
    const diagnostic = { where: call.where, name: this.bashStart ? this.name : undefined, exec };
    return (args, ctx) => this.runFile(cmd, found, args, ctx, diagnostic);
  }

  /** A file by its `#!` line: typed, or the program npx starts. */
  private runFile(
    cmd: string,
    file: Admitted,
    args: string[],
    ctx: CommandContext,
    diagnostic?: { where: string; name?: string; exec?: boolean },
  ): Promise<ShellCommandResult> {
    const own = {
      node: this.commands.get('node'),
      sh: this.commands.get('sh')!,
      bash: this.commands.get('bash')!,
    };
    const fs = this.activeFileSystem();
    const npx = !this.commands.has('npx');
    return runFile(fs, this.execBin, this.execSh, own, cmd, file, args, ctx, npx, diagnostic);
  }
}

/** Builtins that are programs too: `exec` runs the builtin. */
const TEST = new Set(['test', '[']);

const searchOn = (path: string | undefined): Record<string, string> =>
  path === undefined ? {} : { PATH: path };
