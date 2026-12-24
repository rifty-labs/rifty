/**
 * The one executor of a parsed program (ADR-0618): lists, pipelines, subshells, expansion and
 * redirects, as dash for a sh file and a `sh -c` line, as bash for a typed line. What a command
 * is and may be belongs to the host: script-execution.ts (a sh file), shell.ts (a line).
 */
import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { ArithmeticError } from './arithmetic.ts';
import { expandBraces } from './brace-expand.ts';
import { runsProgram } from './command-names.ts';
import { exactExit } from './exit-status.ts';
import { Expansion, type Reading } from './expansion.ts';
import {
  type Fd,
  type Fds,
  deviceFd,
  loneInput,
  loneOutput,
  openDiagnostic,
  openInput,
  openOutput,
  pipe,
  textFd,
  writerOf,
} from './fds.ts';
import { ASSIGNMENT, type Use, assignment } from './script-commands.ts';
import {
  type Command,
  type Dialect,
  type Program,
  type Redirect,
  type Source,
  type Word,
  literalText,
} from './script-tree.ts';
import { Exit, Jump, Return, type State } from './shell-state.ts';
import type { ProcessExit, ShellCommandResult } from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';
import { Xtrace, quoteAssignment } from './xtrace.ts';

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** A redirect failed, its diagnostic written: the command does not start. */
class RedirectFailed {
  /** `status`: a word of it failed, not the opening. */
  constructor(readonly status?: number) {}
}

/** One command, expanded, its descriptors open. */
export interface Call {
  readonly name: string;
  readonly args: readonly string[];
  readonly state: State;
  readonly fds: Fds;
  /** The command's own assignments: a builtin's go with it, but those `export` takes out. */
  readonly assigned: Map<string, string>;
  /** The shell's exported variables and `assigned`. */
  readonly env: Record<string, string>;
  /** The `PATH` it is found on. */
  readonly search: string | undefined;
  /** `command -p`: there only, not in the project's `node_modules/.bin`. */
  readonly standard?: true;
  /** Before a diagnostic that names no shell: the line of the file `.` reads, else nothing. */
  readonly where: string;
  /** The shell's own diagnostic about it. */
  report(message: string): void;
  /** `eval`, `.`: runs the text as if it stood here; one that is no syntax does not, and ends a dash. */
  evaluate(source: Source): Promise<void>;
}
/** One a program needs is far below; one that never ends would take the shell's memory. */
const DEEPEST = 5000;

export interface RunnerHost {
  readonly dialect: Dialect;
  /** `$0`, and the name in the shell's own diagnostics. */
  readonly name: string;
  readonly fs: FsSync;
  readonly guard?: VfsMutationGuard;
  /** Its assignments stay in the shell; a failed redirect of it ends a dash. */
  special(name: string): boolean;
  /** Throws for a command that may not run; none of its effects happened. */
  check(name: string, args: readonly string[], use: Use): void;
  checkRedirect?(op: string, fd: number, target: string): void;
  run(call: Call): Promise<ShellCommandResult>;
  /** `call` runs the shell's own command of that name now. */
  runsOwn?(call: Call): boolean;
  /** Reads the text `eval` and `.` run. */
  parse?(source: Source): { readonly program: Program; readonly warnings: readonly string[] };
  /** Starts `body &`; the shell goes on. */
  background?(
    job: Extract<Command, { kind: 'background' }>,
    state: State,
    fds: Fds,
    /** The shell itself started it, not a subshell or a pipeline's stage. */
    main: boolean,
    source: Source,
  ): void;
  /** A command's redirects are made: `fds` is what it holds from here. */
  redirected?(redirects: readonly Redirect[], fds: Fds): void;
  /** A pipe is read once the jobs writing to it ended too. Throws once the run is cancelled. */
  wait?(jobs: readonly Promise<void>[]): Promise<unknown>;
  /** Throws once the run is cancelled. */
  checkpoint?(): void;
}

export class Runner {
  private readonly file: boolean;
  private readonly bash: boolean;
  private readonly expansion: Expansion;
  private readonly xtrace: Xtrace;
  constructor(
    private readonly host: RunnerHost,
    /** The process's own descriptors: the only ones an `exec`ed program takes. */
    private readonly root: Fds,
    private readonly source: Source,
    /** When a loop or a call last let the host's events in. */
    private readonly clock = { turned: performance.now() },
  ) {
    this.file = host.dialect === 'file';
    this.bash = host.dialect === 'bash';
    this.expansion = new Expansion({
      ...{ dialect: host.dialect, name: host.name, fs: host.fs },
      place: (name, { state, at }) => {
        if (name === 'LINENO') return String(this.line(at));
        if (name === 'FUNCNAME') return state.running;
        return this.source.file ?? (state.running === undefined ? undefined : 'main');
      },
      substitute: (body, from) => this.substitute(body, from),
      fail: (message, status, { fds, at }) => {
        this.report(fds, at, message);
        throw new Exit(status, false);
      },
    });
    this.xtrace = new Xtrace(host.dialect, this.expansion);
  }

  private line(at: number): number {
    const { text, first = 1 } = this.source;
    return first - 1 + text.slice(0, at).split('\n').length;
  }

  /** What a diagnostic starts with: dash names the line, bash a file's. */
  private where(line: number): string {
    const { name } = this.host;
    const { file } = this.source;
    if (this.bash) return `${file === undefined ? name : `${file}: line ${line}`}: `;
    return `${name}: ${line}: ${file === undefined ? '' : `${file}: `}`;
  }

  /** The shell's own diagnostic. */
  private report(fds: Fds, at: number, message: string): void {
    writerOf(fds, 2).write(`${this.where(this.line(at))}${message}\n`);
  }

  /** The one that runs what stands in `source`. */
  private on(source: Source): Runner {
    return source === this.source ? this : new Runner(this.host, this.root, source, this.clock);
  }

  /** `main`: the program's own shell, not a subshell of it. */
  async list(program: Program, state: State, fds: Fds, main: boolean): Promise<void> {
    for (const [index, { join, stages, negate }] of program.entries()) {
      if ((join === '&&' && state.status !== 0) || (join === '||' && state.status === 0)) continue;
      this.host.checkpoint?.();
      const next = program[index + 1]?.join ?? ';';
      const run = (): Promise<void> =>
        stages.length === 1
          ? this.command(stages[0]!, state, fds, main)
          : this.pipeline(stages, state, fds);
      if (negate || next !== ';') {
        try {
          await this.testing(state, run);
        } catch (error) {
          if (error instanceof Jump && negate && this.bash) state.negate();
          throw error;
        }
        if (negate) state.negate();
        continue;
      }
      await run();
      const { kind } = stages[0]!;
      if (stages.length > 1 || kind === 'simple' || kind === 'subshell' || kind === 'arithmetic')
        this.failed(state);
    }
  }

  /** `set -e`: a failed command ends its (sub)shell where nothing tests it. */
  private failed(state: State): void {
    if (state.errexit && !state.tested && state.status !== 0) throw new Exit(state.status);
  }

  private async testing(state: State, run: () => Promise<void>): Promise<void> {
    const { tested } = state;
    state.tested = true;
    try {
      await run();
    } finally {
      state.tested = tested;
    }
  }

  /**
   * Each stage a subshell that runs to its end; the next one reads its bytes. The last one's
   * status; under `pipefail` the last failed one's.
   */
  private async pipeline(stages: readonly Command[], state: State, fds: Fds): Promise<void> {
    let input = fds.get(0);
    let exit = state.exit;
    let failed: ProcessExit | undefined;
    for (const [index, stage] of stages.entries()) {
      const next = index === stages.length - 1 ? undefined : pipe();
      const own = new Map(fds);
      if (input) own.set(0, input);
      if (next) own.set(1, next.output);
      exit = await this.subshell((s) => {
        s.inner = state.inner;
        if (this.bash && stage.kind !== 'simple') s.loops = 0;
        s.alone = true;
        return this.command(stage, s, own, false);
      }, state);
      if (shellCommandExitCode(exit) !== 0) failed = exit;
      input = next?.input;
      if (next) await this.released(next.output);
      this.host.checkpoint?.();
    }
    state.exit = (state.pipefail && failed) || exit;
  }

  /** The background jobs that hold the pipe ended, those they started too. */
  private async released({ held = [] }: Fd): Promise<void> {
    while (held.length > 0) await this.host.wait?.(held.splice(0));
  }

  private async subshell(run: (state: State) => Promise<void>, state: State): Promise<ProcessExit> {
    const own = state.clone();
    try {
      await run(own);
      return own.ended;
    } catch (error) {
      if (error instanceof Exit || error instanceof Return)
        return { code: error.code & 255, signal: null };
      if (error instanceof Jump) return own.exit;
      throw error;
    }
  }

  private async command(command: Command, state: State, fds: Fds, main: boolean): Promise<void> {
    if (command.kind === 'simple') return this.simple(command, state, fds, main);
    if (command.kind === 'background') {
      this.host.background!(command, state, fds, main, this.source);
      state.status = 0;
      return;
    }
    if (command.kind === 'function') {
      const name = literalText(command.name);
      const valid = name === command.name.raw;
      const { text } = this.source;
      // A dash names a file only while `.` reads it.
      const source = this.bash ? this.source : { text };
      if (valid) state.functions.set(name, { body: command.body, source });
      else this.report(fds, command.name.at, `\`${command.name.raw}': not a valid identifier`);
      state.status = valid ? 0 : 1;
      return;
    }
    // bash reads a subshell's redirects in it, dash before it.
    const forked = this.bash && command.kind === 'subshell' ? state.clone() : undefined;
    if (forked) forked.inner = state.inner;
    // A compound's redirects apply to all of it, its words too.
    const { redirects } = command;
    let own = fds;
    try {
      if (redirects.length > 0)
        own = await this.redirect(redirects, state, fds, undefined, undefined, forked);
    } catch (error) {
      if (!(error instanceof RedirectFailed)) throw error;
      state.status = error.status ?? (this.bash ? 1 : 2);
      return this.failed(state);
    }
    if (state.alone) state.inner = true;
    try {
      await this.compound(command, forked ?? state, own, main);
      if (forked) state.exit = forked.exit;
    } finally {
      await this.settle(own, state);
    }
  }

  private async compound(
    command: Exclude<Command, { kind: 'simple' | 'background' | 'function' }>,
    state: State,
    own: Fds,
    main: boolean,
  ): Promise<void> {
    if (command.kind === 'subshell') {
      state.exit = await this.subshell((s) => {
        // `break` knows no loop outside `( )`; in dash it ends the subshell.
        if (this.bash) s.loops = 0;
        return this.list(command.body, s, own, false);
      }, state);
    } else if (command.kind === 'group') {
      await this.list(command.body, state, own, main);
    } else if (command.kind === 'if') {
      for (const branch of command.branches) {
        await this.testing(state, () => this.list(branch.condition, state, own, main));
        if (state.status === 0) return this.list(branch.body, state, own, main);
      }
      if (command.otherwise.length === 0) state.status = 0;
      else await this.list(command.otherwise, state, own, main);
    } else if (command.kind === 'for') {
      const words = command.words
        ? (await this.words(command.words, state, own)).values()
        : state.params.values();
      await this.loop(state, async () => {
        const { value, done } = words.next();
        if (done) return false;
        if (this.bash) {
          const written = command.words?.map(({ raw }) => raw).join(' ') ?? '"$@"';
          const from = { state, fds: own, at: command.at };
          await this.xtrace.line(`for ${command.name} in ${written}`, from);
        }
        state.assign(command.name, value);
        await this.list(command.body, state, own, main);
        return true;
      });
    } else if (command.kind === 'while' || command.kind === 'until') {
      await this.loop(state, async (last) => {
        const over = (): boolean => (state.status === 0) !== (command.kind === 'while');
        try {
          await this.testing(state, () => this.list(command.condition, state, own, main));
        } catch (error) {
          // bash: a `continue` there still is the condition's status.
          if (this.bash && error instanceof Jump && error.levels === 1 && over()) return false;
          throw error;
        }
        if (over()) {
          state.exit = last;
          return false;
        }
        await this.list(command.body, state, own, main);
        return true;
      });
    } else if (command.kind === 'count') {
      const from = { state, fds: own, at: command.init.at };
      const value = async (expression: Word): Promise<bigint | undefined> => {
        if (expression.raw.trim() !== '') return this.arithmetic(expression, from);
        await this.xtrace.line('(( 1 ))', from);
        return 1n;
      };
      if ((await value(command.init)) === undefined) return;
      let started = false;
      let wrong = false;
      await this.loop(state, async () => {
        const stepped = started ? await value(command.step) : 0n;
        started = true;
        const test = stepped === undefined ? undefined : await value(command.test);
        wrong = test === undefined;
        if (!test) return false;
        await this.list(command.body, state, own, main);
        return true;
      });
      if (wrong) state.status = 1;
    } else if (command.kind === 'arithmetic') {
      const { expression } = command;
      const value = await this.arithmetic(expression, { state, fds: own, at: expression.at });
      if (value !== undefined) state.status = value === 0n ? 1 : 0;
    } else if (command.kind === 'case') await this.case(command, state, own, main);
  }

  /** `((…))`; `undefined`: an error, its diagnostic written. */
  private async arithmetic(expression: Word, from: Reading): Promise<bigint | undefined> {
    try {
      return await this.expansion.compute(expression, from, (text) =>
        this.xtrace.line(`(( ${text} ))`, from),
      );
    } catch (error) {
      if (!(error instanceof ArithmeticError)) throw error;
      this.report(from.fds, from.at, `((: ${error.message}`);
      from.state.status = 1;
      return undefined;
    }
  }

  private async case(
    command: Extract<Command, { kind: 'case' }>,
    state: State,
    fds: Fds,
    main: boolean,
  ): Promise<void> {
    const track = { status: 0 };
    if (this.bash)
      await this.xtrace.line(`case ${command.subject.raw} in`, {
        state,
        fds,
        at: command.subject.at,
      });
    const subject = await this.expansion.text(command.subject, {
      ...{ state, fds, at: command.subject.at, track },
    });
    const matched = async (patterns: readonly Word[]): Promise<boolean> => {
      for (const pattern of patterns)
        if (await this.expansion.matches(subject, pattern, { state, fds, at: pattern.at }))
          return true;
      return false;
    };
    // Of the last body run; `$?` in a pattern or a body is the last command's.
    let result: ProcessExit = { code: 0, signal: null };
    let falls = false;
    for (const { patterns, body, end } of command.arms) {
      if (!falls && !(await matched(patterns))) continue;
      await this.list(body, state, fds, main);
      result = body.length > 0 ? state.exit : { code: 0, signal: null };
      if (end === ';;') break;
      falls = end === ';&';
    }
    state.exit = result;
  }

  /** Builtins alone never leave the microtask queue: Ctrl+C could not arrive. */
  private async breathe(): Promise<void> {
    this.host.checkpoint?.();
    if (performance.now() - this.clock.turned <= 50) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    this.clock.turned = performance.now();
    this.host.checkpoint?.();
  }

  /** `turn` runs one body, or says the loop is over; `last`: how the body before it ended. */
  private async loop(state: State, turn: (last: ProcessExit) => Promise<boolean>): Promise<void> {
    let last: ProcessExit = { code: 0, signal: null };
    state.loops++;
    try {
      for (;;) {
        await this.breathe();
        try {
          if (!(await turn(last))) break;
        } catch (error) {
          if (!(error instanceof Jump)) throw error;
          if (error.levels > 1) throw new Jump(error.kind, error.levels - 1);
          if (error.kind === 'break') {
            last = state.exit;
            break;
          }
        }
        last = state.exit;
      }
      state.exit = last;
    } finally {
      state.loops--;
    }
  }

  /** What the command wrote is in its files; a write that failed is its status. */
  private async settle(fds: Fds, state: State, name = this.host.name): Promise<void> {
    for (const { sink } of new Set(fds.values())) {
      if (sink === undefined) continue;
      try {
        await sink.settle();
      } catch (error) {
        this.writeFailed(fds, name, sink.target, error);
        state.status = 1;
      }
    }
  }

  private writeFailed(fds: Fds, name: string, target: string, error: unknown): void {
    writerOf(fds, 2).write(
      `${name}: redirect write failed: ${target}: ${(error as Error).message} [EREDIRECT]\n`,
    );
  }

  private async simple(
    command: Extract<Command, { kind: 'simple' }>,
    state: State,
    fds: Fds,
    main: boolean,
  ): Promise<void> {
    const track = { status: 0 };
    const at = command.words[0]?.at ?? command.assignments[0]?.at ?? 0;
    const from: Reading = { state, fds, at, track };
    const fields: string[] = [];
    // `export` takes its `name=value` operands as assignments: not split.
    let declaration = false;
    const words = this.bash ? command.words.flatMap(expandBraces) : command.words;
    for (const word of words) {
      const assigns = (this.bash ? BASH_ASSIGNMENT : ASSIGNMENT).test(word.raw);
      const split = !(declaration && assigns);
      // `export`'s operands, its name literal or not: `~` and `IFS` outside, as an assignment's.
      if (!split && this.file) assignment(word);
      const read = this.expansion.read(word, from);
      const pieces = read instanceof Promise ? await read : read;
      // bash reads `~` in any `name=value` word as in an assignment.
      const tilde = this.bash && assigns;
      if (split)
        for (const field of this.expansion.fields(word, pieces, state, tilde)) fields.push(field);
      else fields.push(this.expansion.join(word, pieces, state, true));
      // bash decides on the word as written, dash on the first field but `command`.
      const leads = this.bash ? words[0]!.raw : fields.find((f) => !/^(command|--)$/u.test(f));
      declaration = leads === 'export' || leads === 'local';
    }
    const [name, ...args] = fields;
    const called = name === undefined ? undefined : state.functions.get(name);
    const special = name !== undefined && !called && this.host.special(name);
    if (name !== undefined && !called) {
      const own = command.redirects.length > 0;
      this.host.check(name, args, {
        top: main,
        piped: fds.has(0) || command.redirects.some((r) => r.op === '<'),
        redirected: own || fds !== this.root,
        own,
      });
    }
    // bash reads their words in the program's own process: what one assigns or fails at stays there.
    // A redirect of stdin alone has a process too.
    const forks =
      name === undefined
        ? command.redirects.some(({ fd }) => fd === 0)
        : !called && runsProgram(fields);
    const open = async (whole?: Uint8Array): Promise<Fds | undefined> => {
      const forked = this.bash && forks ? state.clone() : undefined;
      if (forked && name !== undefined) forked.inner = state.inner;
      try {
        return await this.redirect(command.redirects, state, fds, at, whole, forked);
      } catch (error) {
        if (!(error instanceof RedirectFailed)) throw error;
        if (special && !this.bash) throw new Exit(2);
        state.status = error.status ?? (this.bash ? 1 : 2);
        return undefined;
      }
    };
    // dash opens the files before it reads the assignments, bash after.
    const dash = !this.bash && !this.file;
    const input =
      name !== undefined && !called && this.host.guard
        ? loneOutput(command.redirects, name, args, state.nounset, dash ? command.assignments : [])
        : undefined;
    // Without redirects nothing waits here: the command starts in the turn its line was submitted.
    let redirected: Fds | undefined = fds;
    const first = command.redirects.length > 0 && dash && !input;
    if (first) redirected = await open();
    if (!redirected) return;

    // Each assignment sees the ones before it, a program in it too; a command's stay with it.
    const names = new Set<string>();
    const scope = name === undefined ? state : state.clone();
    if (scope !== state) {
      scope.inner = state.inner;
      // In dash the names assigned are the command's from then on.
      scope.outer = { state, own: this.bash ? new Set() : names };
    }
    try {
      for (const word of command.assignments) {
        const [, key, append] = /^(\w+)(\+?)=/u.exec(word.raw)!;
        const read = this.expansion.read(word, { ...from, state: scope, fds: redirected });
        const pieces = read instanceof Promise ? await read : read;
        const value = this.expansion.join(word, pieces, scope, true);
        const added = value.slice(value.indexOf('=') + 1);
        const whole = (append ? (scope.vars.get(key!) ?? '') : '') + added;
        names.add(key!);
        // In bash a special builtin's assignments are its own; in dash they stay.
        if (scope !== state && (this.bash || !special)) scope.exported.add(key!);
        scope.set(key!, whole);
        if (!this.bash || !state.xtrace) continue;
        const alone = append && name === undefined;
        await this.xtrace.line(
          alone ? quoteAssignment(`${key}+`, added) : quoteAssignment(key!, whole),
          from,
        );
      }
    } catch (error) {
      if (first) await this.settle(redirected, state, name);
      throw error;
    }
    // bash: the `$?` of a substitution in them.
    if (this.bash && scope !== state) state.exit = scope.exit;
    // A later one can have changed it: `x=1 y=$((x += 1))`.
    const assignments = [...names].map((key): [string, string] => [key, scope.vars.get(key)!]);
    if (state.xtrace) await this.xtrace.command(fields, assignments, from);
    if (special && !this.bash) for (const pair of assignments) state.assign(...pair);
    // The command's environment and search path carry its assignments, a special builtin's too.
    const [env, search] = [state.env(assignments), scope.vars.get('PATH')];
    const assigned = new Map(assignments);
    const callOn = (on: Fds): Call => {
      const report = (message: string): void => this.report(on, at, message);
      const evaluate = (source: Source): Promise<void> =>
        this.evaluate(source, state, on, at, main);
      const where = this.source.file === undefined ? '' : this.where(this.line(at));
      return { name: name!, args, state, fds: on, assigned, env, search, where, report, evaluate };
    };
    const whole = input && (await this.whole(input, state, callOn, at));
    if (command.redirects.length > 0 && !first) redirected = await open(whole);
    if (!redirected) return;
    if (name === undefined) {
      state.status = track.status;
      return;
    }
    try {
      if (whole) this.host.checkpoint?.();
      if (called) {
        const { body } = called;
        const { file } = this.source;
        // A dash names the file it is reading, wherever the function is from.
        const source = this.bash || file === undefined ? called.source : { ...called.source, file };
        const run = (): Promise<void> => this.on(source).command(body, state, redirected, main);
        return await this.deeper(name, state, redirected, at, () =>
          state.call(name, args, assigned, run),
        );
      }
      state.exit = exactExit(whole ? 0 : await this.host.run(callOn(redirected)));
    } finally {
      await this.settle(redirected, state, name);
    }
  }

  /** A call inside a call: its depth has a bound. */
  private async deeper(
    name: string,
    state: State,
    fds: Fds,
    at: number,
    run: () => Promise<void>,
  ): Promise<void> {
    await this.breathe();
    if (state.depth >= DEEPEST) {
      this.report(fds, at, `${name}: maximum function nesting level exceeded (${DEEPEST})`);
      throw new Exit(1, false);
    }
    state.depth++;
    try {
      await run();
    } finally {
      state.depth--;
    }
  }

  private async evaluate(
    given: Source,
    state: State,
    fds: Fds,
    at: number,
    main: boolean,
  ): Promise<void> {
    const evals = given.file === undefined;
    const { file } = this.source;
    // To bash its first line is the one it stands on.
    const source =
      evals && this.bash
        ? { ...given, first: this.line(at), ...(file === undefined ? {} : { file }) }
        : given;
    let parsed: ReturnType<NonNullable<RunnerHost['parse']>>;
    try {
      parsed = this.host.parse!(source);
    } catch (error) {
      if (!(error instanceof ScriptSyntaxError)) throw error;
      this.on(source).misread(error, evals, fds);
      if (!this.bash) throw new Exit(2, false);
      state.status = 2;
      return;
    }
    const { program, warnings } = parsed;
    for (const warning of warnings) this.report(fds, 0, warning);
    if (program.length === 0) state.status = 0;
    else
      await this.deeper(source.file ?? 'eval', state, fds, 0, async () => {
        state.level++;
        try {
          await this.on(source).list(program, state, fds, main);
        } finally {
          state.level--;
        }
      });
  }

  /** `source` is no syntax: where, and bash's look at the line. */
  private misread({ message, line: at }: ScriptSyntaxError, evals: boolean, fds: Fds): void {
    const { text, file, first = 1 } = this.source;
    const line = first - 1 + at;
    const why = message.replace(/^shell: /u, '');
    const err = writerOf(fds, 2);
    if (!this.bash) {
      err.write(`${this.where(line)}${evals ? 'eval: ' : ''}${why}\n`);
      return;
    }
    const where = `${file ?? this.host.name}: ${evals ? 'eval: ' : ''}line ${line}: `;
    err.write(`${where}${why}\n`);
    if (why.includes(' near ')) err.write(`${where}\`${text.split('\n')[at - 1]}'\n`);
  }

  /** The fields of a `for`'s words. */
  private async words(words: readonly Word[], state: State, fds: Fds): Promise<string[]> {
    const fields: string[] = [];
    for (const word of this.bash ? words.flatMap(expandBraces) : words)
      for (const field of await this.split(word, state, fds)) fields.push(field);
    return fields;
  }

  private async split(word: Word, state: State, fds: Fds): Promise<string[]> {
    const pieces = await this.expansion.read(word, { state, fds, at: word.at });
    return this.expansion.fields(word, pieces, state);
  }

  /** What the command prints, if that is all it does; a failure or a diagnostic runs in its turn. */
  private async whole(
    input: readonly Redirect[],
    state: State,
    callOn: (fds: Fds) => Call,
    at: number,
  ): Promise<Uint8Array | undefined> {
    const own = new Map(this.root);
    await this.apply(input, own, state, own, at);
    const out = pipe();
    const err = pipe();
    const call = callOn(own.set(1, out.output).set(2, err.output));
    if (!this.host.runsOwn?.(call)) return undefined;
    const result = await this.host.run(call);
    return shellCommandExitCode(result) === 0 && err.bytes().length === 0 ? out.bytes() : undefined;
  }

  /** Apply redirects in order, each target opened before the command starts. */
  private async redirect(
    redirects: readonly Redirect[],
    state: State,
    fds: Fds,
    at = redirects[0]!.target.at,
    whole?: Uint8Array,
    forked?: State,
  ): Promise<Fds> {
    const own = new Map(fds);
    try {
      await this.apply(redirects, own, state, fds, at, whole, forked);
      this.host.redirected?.(redirects, own);
      return own;
    } catch (error) {
      // A diagnostic can be in a file this list opened.
      if (error instanceof RedirectFailed) await this.settle(own, state);
      throw error;
    }
  }

  private async apply(
    redirects: readonly Redirect[],
    own: Map<number, Fd>,
    state: State,
    fds: Fds,
    at: number,
    whole?: Uint8Array,
    forked?: State,
  ): Promise<void> {
    const fail = (message: string): never => {
      this.report(own, at, message);
      throw new RedirectFailed();
    };
    const access = { fs: this.host.fs, guard: this.host.guard, cwd: state.cwd };
    const open = async (op: string, target: string): Promise<Fd> => {
      try {
        const device = deviceFd(target, own);
        if (device) {
          if (whole?.length) device.writer?.write(whole);
          return device;
        }
        return op === '<'
          ? openInput(access, target)
          : await openOutput(access, target, op === '>>', whole);
      } catch (error) {
        return this.openFailed(own, op, target, error, fail);
      }
    };
    // dash reads every name, then opens the first; a here-document it reads in its turn.
    const names = new Map<Redirect, string>();
    if (!this.bash)
      for (const redirect of redirects)
        if (redirect.op !== '<<')
          names.set(redirect, await this.target(redirect.target, { state, fds, at }, fail));
    for (const redirect of redirects) {
      const { op, fd, target } = redirect;
      // An error in dash's here-document is a failed redirect.
      const goesOn = forked !== undefined || (op === '<<' && !this.bash);
      const read = (reading: Promise<string>): Promise<string> =>
        reading.catch((error: unknown) => {
          throw goesOn && error instanceof Exit ? new RedirectFailed(error.code) : error;
        });
      if (op === '<<' || op === '<<<') {
        const text = await read(this.expansion.text(target, { state: forked ?? state, fds, at }));
        own.set(fd, textFd(op === '<<' ? text : `${text}\n`));
        continue;
      }
      const word =
        names.get(redirect) ??
        (await read(this.target(target, { state: forked ?? state, fds, at }, fail)));
      this.host.checkRedirect?.(op, fd, word);
      if (op !== '>&' && op !== '<&') own.set(fd, await open(op, word));
      else if (word === '-') own.delete(fd);
      else if (/^\d+$/u.test(word)) {
        own.set(fd, own.get(Number(word)) ?? fail(`${word}: Bad file descriptor`));
      } else if (this.bash && op === '>&' && fd === 1) {
        // bash's other spelling of `&>word`.
        const both = await open('>', word);
        own.set(1, both).set(2, both);
      } else fail(this.bash ? `${target.raw}: ambiguous redirect` : 'Syntax error: Bad fd number');
    }
  }

  private async target(
    target: Word,
    from: Reading,
    fail: (message: string) => never,
  ): Promise<string> {
    if (!this.bash) return this.expansion.text(target, from);
    const fields: string[] = [];
    for (const word of expandBraces(target))
      fields.push(...(await this.split(word, from.state, from.fds)));
    return fields.length === 1 ? fields[0]! : fail(`${target.raw}: ambiguous redirect`);
  }

  private openFailed(
    fds: Fds,
    op: string,
    target: string,
    error: unknown,
    fail: (message: string) => never,
  ): never {
    if (error instanceof NotImplementedError) throw error;
    const why = openDiagnostic(this.bash, op, target, error);
    if (why !== undefined) return fail(why);
    // The store's or the host's own refusal, in its words.
    if (op === '<') throw error;
    this.writeFailed(fds, this.host.name, target, error);
    throw new RedirectFailed();
  }

  private async substitute(body: Program, { state, fds, track }: Reading): Promise<string> {
    const file = this.bash ? loneInput(body) : undefined;
    const output = pipe();
    const exit = await this.subshell(async (own) => {
      // bash starts it without `set -e`; dash without the test around it.
      if (this.bash) own.errexit = false;
      else own.tested = false;
      own.level++;
      const inner = new Map(fds).set(1, output.output);
      if (!file) return this.list(body, own, inner, false);
      const chunk = await (await this.redirect(file, own, inner)).get(0)?.reader?.read();
      if (chunk) output.output.writer!.write(chunk);
      own.status = 0;
    }, state).catch((error: unknown) => {
      if (error instanceof RedirectFailed) return { code: 1, signal: null } as const;
      throw error;
    });
    await this.released(output.output);
    const status = shellCommandExitCode(exit);
    if (track) track.status = status;
    // bash: a `$?` later in the same command is the substitution's.
    if (this.bash) state.status = status;
    return decoder.decode(output.bytes()).replaceAll('\0', '').replace(/\n+$/u, '');
  }
}

const BASH_ASSIGNMENT = /^[a-zA-Z_]\w*\+?=/u;
