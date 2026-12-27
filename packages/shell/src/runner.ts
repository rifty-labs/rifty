/**
 * The one executor of a parsed program (ADR-0618): lists, pipelines, subshells, expansion and
 * redirects, as dash for a sh file and a `sh -c` line, as bash for a typed line. What a command
 * is and may be belongs to the host, shell.ts.
 */
import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { ArithmeticError } from './arithmetic.ts';
import { expandBraces } from './brace-expand.ts';
import type { Call } from './builtin.ts';
import { runsProgram } from './command-names.ts';
import { exactExit } from './exit-status.ts';
import { Expansion, type Reading } from './expansion.ts';
import { type Fd, type Fds, keep, loneInput, loneOutput, pipe, writerOf } from './fds.ts';
import { RedirectFailed, Redirects } from './redirects.ts';
import {
  type Command,
  type Dialect,
  type Program,
  type Redirect,
  type Source,
  type Word,
  literalText,
} from './script-tree.ts';
import { Exit, INT, Interrupted, Jump, type State, Unassignable, endOf } from './shell-state.ts';
import { afterCommand, finish, readByShell } from './traps.ts';
import type { ProcessExit, ShellCommandResult } from './types.ts';
import { ScriptSyntaxError } from './word-syntax.ts';
import { Xtrace, quoteAssignment } from './xtrace.ts';

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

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
  check(name: string, args: readonly string[]): void;
  run(call: Call): Promise<ShellCommandResult>;
  /** `call` runs the shell's own command of that name now. */
  runsOwn?(call: Call): boolean;
  /** Reads the text `eval` and `.` run. */
  parse?(source: Source): { readonly program: Program; readonly warnings: readonly string[] };
  /** Reads `PS4`. */
  parsePrompt?(text: string): Word;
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
  /** Ends the shell's own reads. */
  readonly signal: AbortSignal;
  readonly last?: boolean;
}

export class Runner {
  private readonly bash: boolean;
  private readonly expansion: Expansion;
  private readonly xtrace: Xtrace;
  private readonly redirects: Redirects;
  constructor(
    private readonly host: RunnerHost,
    /** The process's own descriptors: the only ones an `exec`ed program takes. */
    private readonly root: Fds,
    private readonly source: Source,
    /** When a loop or a call last let the host's events in. */
    private readonly clock = { turned: performance.now() },
  ) {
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
    this.xtrace = new Xtrace(host.dialect, this.expansion, (text, { fds, at }) => {
      try {
        return host.parsePrompt!(text);
      } catch (error) {
        if (!(error instanceof ScriptSyntaxError)) throw error;
        this.report(fds, at, reason(error));
        throw new Exit(2, false);
      }
    });
    this.redirects = new Redirects(host, this.expansion, (...told) => this.report(...told));
  }

  private line(at: number): number {
    const { text, first = 1 } = this.source;
    return first - 1 + text.slice(0, at).split('\n').length;
  }

  /** What a diagnostic starts with: dash names the line, bash a file's. */
  private where(line: number, { file } = this.source): string {
    const { name } = this.host;
    if (this.bash) return `${file === undefined ? name : `${file}: line ${line}`}: `;
    return `${name}: ${line}: ${file === undefined ? '' : `${file}: `}`;
  }

  /** The shell's own diagnostic. */
  private report(fds: Fds, at: number, message: string, source = this.source): void {
    writerOf(fds, 2).write(`${this.where(this.line(at), source)}${message}\n`);
  }

  /** The one that runs what stands in `source`. */
  private on(source: Source): Runner {
    return source === this.source ? this : new Runner(this.host, this.root, source, this.clock);
  }

  run(program: Program, state: State, fds: Fds, main: boolean): Promise<void> {
    return this.finish(() => this.list(program, state, fds, main), state, fds, main);
  }

  private finish(run: () => Promise<void>, state: State, fds: Fds, main: boolean): Promise<void> {
    return finish(
      state,
      run,
      (text) => this.evaluate({ text }, state, fds, 'exit trap', main),
      this.bash && main && !this.host.last,
      this.bash,
    );
  }

  /** `main`: the program's own shell, not a subshell of it. */
  async list(program: Program, state: State, fds: Fds, main: boolean): Promise<void> {
    const act = (text: string): Promise<void> => this.evaluate({ text }, state, fds, 0, main);
    for (const [index, { join, stages, negate }] of program.entries()) {
      // A key in the words of what runs this list, a `for`'s or a call's: the action comes first.
      if (state.pendingInt) await afterCommand(state, this.bash, state.exit, act);
      if ((join === '&&' && state.status !== 0) || (join === '||' && state.status === 0)) continue;
      this.host.checkpoint?.();
      const next = program[index + 1]?.join ?? ';';
      const run = async (): Promise<void> => {
        const { exit } = state;
        await (stages.length === 1
          ? this.command(stages[0]!, state, fds, main)
          : this.pipeline(stages, state, fds));
        if (stages[1] || stages[0]!.kind === 'subshell') state.waited(state.exit);
        if (state.pendingInt || state.exit.signal) await afterCommand(state, this.bash, exit, act);
      };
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
      const { keys } = state.top;
      exit = await this.subshell(state, own, (s) => {
        s.inner = state.inner;
        if (this.bash && stage.kind !== 'simple') s.loops = 0;
        s.alone = true;
        s.shed('stage', stage);
        return this.command(stage, s, own, false);
      }).catch((error) => {
        // The later stages would end by the key too.
        throw next && error instanceof Interrupted ? new Interrupted() : error;
      });
      if (shellCommandExitCode(exit) !== 0) failed = exit;
      if (next && state.top.keys !== keys) {
        exit = INT; // the later stages had the key too
        break;
      }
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

  private async subshell(
    state: State,
    fds: Fds,
    run: (state: State) => Promise<void>,
  ): Promise<ProcessExit> {
    state.jobs.forked(this.bash);
    const own = state.clone();
    if (!this.bash) {
      own.jobs.clear();
      own.exitTrap = state.exitTrap;
    } else own.forked = own.waits = true;
    try {
      await state.inside(own, () => this.finish(() => run(own), own, fds, false));
      return own.ended;
    } catch (error) {
      const end = endOf(error, own);
      if (end) return end;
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
    if (forked) {
      state.jobs.forked(this.bash);
      forked.inner = state.inner;
    }
    // A compound's redirects apply to all of it, its words too.
    const { redirects } = command;
    let own = fds;
    let changed: ReadonlySet<number> | undefined;
    try {
      if (redirects.length > 0)
        ({ fds: own, changed } = await this.redirects.open(
          redirects,
          state,
          fds,
          undefined,
          undefined,
          forked,
        ));
    } catch (error) {
      if (!(error instanceof RedirectFailed)) throw error;
      state.exit = error.exit ?? { code: this.bash ? 1 : 2, signal: null };
      return forked ? undefined : this.failed(state);
    }
    if (state.alone) state.inner = true;
    try {
      await this.compound(command, forked ?? state, own, main);
      if (forked) state.exit = forked.exit;
    } finally {
      // `{ exec > file; } 2> log`: the group takes back its own redirects only.
      if (own !== fds) keep(fds, own, changed);
      await this.redirects.settle(own, state);
    }
  }

  private async compound(
    command: Exclude<Command, { kind: 'simple' | 'background' | 'function' }>,
    state: State,
    own: Fds,
    main: boolean,
  ): Promise<void> {
    if (command.kind === 'subshell') {
      const fds = new Map(own);
      state.exit = await this.subshell(state, fds, (s) => {
        // `break` knows no loop outside `( )`; in dash it ends the subshell.
        if (this.bash) s.loops = 0;
        s.jobs.clear();
        return this.list(command.body, s, fds, false);
      });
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
        ? (await this.words(command.words, { state, fds: own, at: command.at })).values()
        : state.params.values();
      let wrong = false;
      await this.loop(state, async () => {
        const { value, done } = words.next();
        if (done) return false;
        if (this.bash) {
          const written = command.words?.map(({ raw }) => raw).join(' ') ?? '"$@"';
          const from = { state, fds: own, at: command.at };
          await this.xtrace.line(`for ${command.name} in ${written}`, from);
        }
        try {
          state.assign(command.name, value);
        } catch (error) {
          if (!(error instanceof Unassignable)) throw error;
          this.report(own, command.at, error.message);
          wrong = true;
          return false;
        }
        await this.list(command.body, state, own, main);
        return true;
      });
      if (wrong) state.status = 1;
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
      const unassignable = error instanceof Unassignable;
      if (!unassignable && !(error instanceof ArithmeticError)) throw error;
      this.report(from.fds, from.at, `${unassignable ? '' : '((: '}${error.message}`);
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

  private async simple(
    command: Extract<Command, { kind: 'simple' }>,
    state: State,
    fds: Fds,
    main: boolean,
  ): Promise<void> {
    const track = { status: 0 };
    const at = command.assignments[0]?.at ?? command.words[0]?.at ?? 0;
    const from: Reading = { state, fds, at, track };
    const fields: string[] = [];
    // `export` takes its `name=value` operands as assignments: not split.
    let declaration = false;
    const words = this.bash ? command.words.flatMap(expandBraces) : command.words;
    for (const word of words) {
      const assigns = (this.bash ? BASH_ASSIGNMENT : ASSIGNMENT).test(word.raw);
      const split = !(declaration && assigns);
      const read = this.expansion.read(word, from);
      const pieces = read instanceof Promise ? await read : read;
      // bash reads `~` in any `name=value` word as in an assignment.
      const tilde = this.bash && assigns;
      if (split)
        for (const field of this.expansion.fields(pieces, state, tilde)) fields.push(field);
      else fields.push(this.expansion.join(pieces, state, true));
      // bash decides on the word as written, dash on the first field but `command`.
      const leads = this.bash ? words[0]!.raw : fields.find((f) => !/^(command|--)$/u.test(f));
      declaration = leads === 'export' || leads === 'local';
    }
    const [name, ...args] = fields;
    const called = name === undefined ? undefined : state.functions.get(name);
    const special = name !== undefined && !called && this.host.special(name);
    if (name !== undefined && !called) this.host.check(name, args);
    // bash reads their words in the program's own process: what one assigns or fails at stays there.
    // A redirect of stdin alone has a process too.
    const forks =
      name === undefined
        ? command.redirects.some(({ fd }) => fd === 0)
        : !called && runsProgram(fields);
    let changed: ReadonlySet<number> | undefined;
    if (forks && (this.bash || name !== undefined)) state.jobs.forked(this.bash);
    const open = async (whole?: Uint8Array): Promise<Fds | undefined> => {
      const forked = this.bash && forks ? state.clone() : undefined;
      if (forked && name !== undefined) [forked.inner, forked.sheds] = [state.inner, 'stage'];
      try {
        const own = await this.redirects.open(command.redirects, state, fds, at, whole, forked);
        changed = own.changed;
        return own.fds;
      } catch (error) {
        if (!(error instanceof RedirectFailed)) throw error;
        if (special && !this.bash) throw new Exit(2);
        state.exit = error.exit ?? { code: this.bash ? 1 : 2, signal: null };
        return undefined;
      }
    };
    // dash opens the files before it reads the assignments, bash after.
    const dash = !this.bash;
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
    const scope = name === undefined ? state : state.clone(true);
    if (scope !== state) {
      scope.inner = state.inner;
      // In dash the names assigned are the command's from then on.
      scope.outer = { state, own: this.bash ? new Set() : names };
    }
    try {
      for (const word of command.assignments) {
        const [, key, append] = /^(\w+)(\+?)=/u.exec(word.raw)!;
        // Its value is not read.
        if (scope !== state && scope.readonly.has(key!)) {
          this.report(redirected, at, `${key}: readonly variable`);
          continue;
        }
        const read = this.expansion.read(word, { ...from, state: scope, fds: redirected });
        const pieces = read instanceof Promise ? await read : read;
        const value = this.expansion.join(pieces, scope, true);
        if (scope !== state) scope.plain(key!);
        names.add(key!);
        // In bash a special builtin's assignments are its own; in dash they stay.
        if (scope !== state && (this.bash || !special)) scope.exported.add(key!);
        const given = value.slice(value.indexOf('=') + 1);
        const whole = append ? scope.appended(key!, given) : given;
        if (this.bash && state.xtrace) {
          const alone = append && name === undefined;
          await this.xtrace.line(
            alone ? quoteAssignment(`${key}+`, given) : quoteAssignment(key!, whole),
            from,
          );
        }
        scope.set(key!, whole);
      }
    } catch (error) {
      if (error instanceof Unassignable) this.report(redirected, at, error.message);
      if (first) await this.redirects.settle(redirected, state, name);
      throw error instanceof Unassignable ? new Exit(1, false) : error;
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
      const { text } = this.source;
      // A dash's own command names no file.
      const source = this.bash ? this.source : { text };
      const report = (message: string): void => this.report(on, at, message, source);
      const value = (each: string) => this.expansion.value(each, { state, at });
      const evaluate = (source: Source): Promise<void> =>
        this.evaluate(source, state, on, at, main);
      const named = this.source.file !== undefined || (this.bash && state.exitTrap !== undefined);
      const where = named ? this.where(this.line(at)) : '';
      return {
        ...{ name: name!, args, state, fds: on, assigned, env, search, where },
        ...{ report, evaluate, value, keep: () => keep(fds, on) },
      };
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
      // bash's `jobs | …` lists the shell's.
      const asks = !called && fields.find((field) => field !== 'command') === 'jobs';
      if (state.sheds && !(asks && state.sheds === 'stage')) state.jobs.clear();
      state.sheds = undefined;
      if (called) {
        const { body } = called;
        const { file } = this.source;
        // `set -u` in a function ends a job or a stage as it ends the shell.
        state.alone = false;
        // A dash names the file it is reading, wherever the function is from.
        const source = this.bash || file === undefined ? called.source : { ...called.source, file };
        const run = (): Promise<void> => this.on(source).command(body, state, redirected, main);
        return await this.deeper(name, state, redirected, at, () =>
          state.call(name, args, assigned, run, this.bash),
        );
      }
      state.exit = exactExit(whole ? 0 : await this.host.run(callOn(redirected)));
    } finally {
      // So does a call, `eval` and `.`.
      if (redirected !== fds) keep(fds, redirected, changed);
      await this.redirects.settle(redirected, state, name);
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
    at: number | 'exit trap',
    main: boolean,
  ): Promise<void> {
    const evals = at !== 'exit trap' && given.file === undefined;
    const { file } = this.source;
    // To bash its first line is the one it stands on; a dash says `eval` where it names a file.
    const source = !evals
      ? given
      : this.bash
        ? { ...given, first: this.line(at), ...(file === undefined ? {} : { file }) }
        : { ...given, file: 'eval' };
    let parsed: ReturnType<NonNullable<RunnerHost['parse']>>;
    try {
      parsed = this.host.parse!(this.bash ? source : given);
    } catch (error) {
      if (!(error instanceof ScriptSyntaxError)) throw error;
      const label = at === 'exit trap' ? 'exit trap: ' : evals ? 'eval: ' : '';
      this.on(source).misread(error, label, fds);
      if (!this.bash) throw new Exit(2, false);
      state.status = 2;
      return;
    }
    const { program, warnings } = parsed;
    // At the end of the text it is.
    const end = source.text.replace(/\n$/u, '').length;
    for (const warning of warnings) this.on(source).report(fds, end, warning);
    if (program.length === 0) state.status = 0;
    else if (at === 'exit trap') await this.on(source).list(program, state, fds, main);
    else
      await this.deeper(source.file ?? 'eval', state, fds, 0, async () => {
        const { tested } = state;
        // To a dash a file is a program of its own: `. ./f || …` does not test what is in it.
        if (!this.bash && !evals) state.tested = false;
        state.level++;
        try {
          await this.on(source).list(program, state, fds, main);
        } finally {
          state.level--;
          state.tested = tested;
        }
      });
  }

  /** `source` is no syntax: where, and bash's look at the line. */
  private misread({ message, line: at }: ScriptSyntaxError, label: string, fds: Fds): void {
    const { text, file, first = 1 } = this.source;
    const line = first - 1 + at;
    const why = reason({ message });
    const err = writerOf(fds, 2);
    if (!this.bash) {
      err.write(`${this.where(line)}${why}\n`);
      return;
    }
    const where = `${file ?? this.host.name}: ${label}line ${line}: `;
    err.write(`${where}${why}\n`);
    if (why.includes(' near ')) err.write(`${where}\`${text.split('\n')[at - 1]}'\n`);
  }

  /** The fields of a `for`'s words. */
  private async words(words: readonly Word[], from: Reading): Promise<string[]> {
    const fields: string[] = [];
    for (const word of this.bash ? words.flatMap(expandBraces) : words)
      for (const field of await this.expansion.split(word, from)) fields.push(field);
    return fields;
  }

  /** What the command prints, if that is all it does; a failure or a diagnostic runs in its turn. */
  private async whole(
    input: readonly Redirect[],
    state: State,
    callOn: (fds: Fds) => Call,
    at: number,
  ): Promise<Uint8Array | undefined> {
    const own = new Map(this.root);
    // Read again in its turn, that time for good.
    await this.redirects.apply(input, own, state.clone(), own, at);
    const out = pipe();
    const err = pipe();
    const call = callOn(own.set(1, out.output).set(2, err.output));
    if (!this.host.runsOwn?.(call)) return undefined;
    const result = await this.host.run(call);
    return shellCommandExitCode(result) === 0 && err.bytes().length === 0 ? out.bytes() : undefined;
  }

  private async substitute(body: Program, { state, fds, track }: Reading): Promise<string> {
    const file = this.bash ? loneInput(body) : undefined;
    const output = pipe();
    const inner = new Map(fds).set(1, output.output);
    const exit = await this.subshell(state, inner, async (own) => {
      // bash starts it without `set -e`; dash without the test around it.
      own.forked = false;
      own.top.listens();
      if (this.bash) {
        own.errexit = false;
        own.exitTrap = state.exitTrap;
      } else own.tested = false;
      own.level++;
      if (body.length === 0) own.status = 0;
      if (!file) return this.list(body, own, inner, false);
      const { reader } = (await this.redirects.open(file, own, inner)).fds.get(0) ?? {};
      for (;;) {
        const chunk = reader && (await readByShell(reader, state.self, this.host.signal));
        if (!chunk) break;
        output.output.writer!.write(chunk);
      }
      own.status = 0;
    }).catch((error: unknown) => {
      if (error instanceof RedirectFailed) return { code: 1, signal: null } as const;
      throw error;
    });
    // The interactive bash does not wait after a key.
    if (!(state.self.interactive && state.self.pendingInt)) await this.released(output.output);
    state.self.died();
    const status = shellCommandExitCode(exit);
    if (track) track.status = status;
    // bash: a `$?` later in the same command is the substitution's.
    if (this.bash) state.status = status;
    return decoder.decode(output.bytes()).replaceAll('\0', '').replace(/\n+$/u, '');
  }
}

const reason = ({ message }: { readonly message: string }): string =>
  message.replace(/^shell: /u, '');
const ASSIGNMENT = /^[a-zA-Z_]\w*=/u;
const BASH_ASSIGNMENT = /^[a-zA-Z_]\w*\+?=/u;
