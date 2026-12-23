/**
 * The one executor of a parsed program (ADR-0618): lists, pipelines, subshells, expansion and
 * redirects, as dash for a sh file and a `sh -c` line, as bash for a typed line. What a command
 * is and may be belongs to the host: script-execution.ts (a sh file), shell.ts (a line).
 */
import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';
import { expandBraces } from './brace-expand.ts';
import { escapeRegExp, strerror } from './commands/_shared.ts';
import {
  type Fd,
  type Fds,
  deviceFd,
  loneOutput,
  openInput,
  openOutput,
  pipe,
  textFd,
  writerOf,
} from './fds.ts';
import { type Field, expandGlob } from './glob-expand.ts';
import { ASSIGNMENT, type Use, assignment } from './script-commands.ts';
import type { Command, Dialect, Part, Program, Redirect, Word } from './script-syntax.ts';
import { Exit, Jump, type State } from './shell-state.ts';
import type { ProcessExit, ShellCommandResult } from './types.ts';

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const encoder = new TextEncoder();

/** A redirect failed, its diagnostic written: the command does not start. */
class RedirectFailed {}

export function exactExit(result: ShellCommandResult): ProcessExit {
  const code = shellCommandExitCode(result); // refuses a malformed result
  return typeof result === 'number' ? { code, signal: null } : result;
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
  /** The shell's own diagnostic about it. */
  report(message: string): void;
}

export interface RunnerHost {
  readonly dialect: Dialect;
  /** `$0`, and the name in the shell's own diagnostics. */
  readonly name: string;
  readonly source: string;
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
  /** Starts `body &`; the shell goes on. */
  background?(
    job: Extract<Command, { kind: 'background' }>,
    state: State,
    fds: Fds,
    /** The shell itself started it, not a subshell or a pipeline's stage. */
    main: boolean,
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
  /** When a loop last let the host's events in. */
  private turned = performance.now();
  constructor(
    private readonly host: RunnerHost,
    /** The process's own descriptors: the only ones an `exec`ed program takes. */
    private readonly root: Fds,
  ) {
    this.file = host.dialect === 'file';
    this.bash = host.dialect === 'bash';
  }

  /** The shell's own diagnostic: dash names the line. */
  private report(fds: Fds, at: number, message: string): void {
    const { name, source } = this.host;
    const line = this.bash ? '' : ` ${source.slice(0, at).split('\n').length}:`;
    writerOf(fds, 2).write(`${name}:${line} ${message}\n`);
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
      if (stages.length > 1 || kind === 'simple' || kind === 'subshell') this.failed(state);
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
        if (this.bash && stage.kind !== 'simple') s.loops = 0;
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
      return own.exit;
    } catch (error) {
      if (error instanceof Exit) return { code: error.code, signal: null };
      if (error instanceof Jump) return own.exit;
      throw error;
    }
  }

  private async command(command: Command, state: State, fds: Fds, main: boolean): Promise<void> {
    if (command.kind === 'simple') return this.simple(command, state, fds, main);
    if (command.kind === 'background') {
      this.host.background!(command, state, fds, main);
      state.status = 0;
      return;
    }
    // A compound's redirects apply to all of it, its words too.
    let own: Fds;
    try {
      own = command.redirects.length ? await this.redirect(command.redirects, state, fds) : fds;
    } catch (error) {
      if (!(error instanceof RedirectFailed)) throw error;
      state.status = this.bash ? 1 : 2;
      return this.failed(state);
    }
    try {
      await this.compound(command, state, own, main);
    } finally {
      await this.settle(own, state);
    }
  }

  private async compound(
    command: Exclude<Command, { kind: 'simple' | 'background' }>,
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
    } else if (command.kind === 'case') {
      // dash matches bytes: `?` is one byte of a UTF-8 character.
      const subject = await this.text(command.subject, state, own);
      const bytes = new TextDecoder('latin1').decode(encoder.encode(subject));
      for (const arm of command.arms) {
        for (const pattern of arm.patterns) {
          if (patternOf(pattern).test(bytes)) {
            if (arm.body.length === 0) state.status = 0;
            return this.list(arm.body, state, own, main);
          }
        }
      }
      state.status = 0;
    }
  }

  /** `turn` runs one body, or says the loop is over; `last`: how the body before it ended. */
  private async loop(state: State, turn: (last: ProcessExit) => Promise<boolean>): Promise<void> {
    let last: ProcessExit = { code: 0, signal: null };
    state.loops++;
    try {
      for (;;) {
        this.host.checkpoint?.();
        // Builtins alone never leave the microtask queue: Ctrl+C could not arrive.
        if (performance.now() - this.turned > 50) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          this.turned = performance.now();
          this.host.checkpoint?.();
        }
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
    const fields: string[] = [];
    // `export` takes its `name=value` operands as assignments: not split.
    let declaration = false;
    const words = this.bash ? command.words.flatMap(expandBraces) : command.words;
    for (const word of words) {
      const assigns = (this.bash ? BASH_ASSIGNMENT : ASSIGNMENT).test(word.raw);
      const split = !(declaration && assigns);
      // `export`'s operands, its name literal or not: `~` and `IFS` outside, as an assignment's.
      if (!split && this.file) assignment(word);
      const read = this.values(word, state, fds, track);
      const values = read instanceof Promise ? await read : read;
      // bash reads `~` in any `name=value` word as in an assignment.
      const tilde = this.bash && assigns;
      if (split) for (const field of this.fields(word, values, state, tilde)) fields.push(field);
      else fields.push(this.join(word, values, state, true));
      // bash decides on the word as written, dash on the first field but `command`.
      declaration = (this.bash ? words[0]!.raw : fields.find((f) => f !== 'command')) === 'export';
    }
    // Each assignment sees the ones before it, a program in it too.
    const scope = state.clone();
    scope.inner = state.inner;
    const assignments: [string, string][] = [];
    for (const word of command.assignments) {
      const [, name, append] = /^(\w+)(\+?)=/u.exec(word.raw)!;
      const read = this.values(word, scope, fds, track);
      const value = this.join(word, read instanceof Promise ? await read : read, scope, true);
      const pair: [string, string] = [
        name!,
        (append ? (scope.vars.get(name!) ?? '') : '') + value.slice(value.indexOf('=') + 1),
      ];
      scope.vars.set(...pair);
      if (fields.length > 0 || state.allexport) scope.exported.add(name!);
      assignments.push(pair);
    }
    const keep = (): void => {
      for (const [name, value] of assignments) state.assign(name, value);
    };
    const at = command.words[0]?.at ?? command.assignments[0]?.at ?? 0;
    const [name, ...args] = fields;
    const special = name !== undefined && this.host.special(name);
    if (name !== undefined) {
      const own = command.redirects.length > 0;
      this.host.check(name, args, {
        top: main,
        piped: fds.has(0) || command.redirects.some((r) => r.op === '<'),
        redirected: own || fds !== this.root,
        own,
      });
    }
    // In bash a special builtin's assignments are its own; in dash they stay.
    if (name === undefined || (special && !this.bash)) keep();
    // The command's environment and search path carry its assignments, a special builtin's too.
    const [env, search] = [state.env(assignments), scope.vars.get('PATH')];
    const assigned = new Map(assignments);
    const callOn = (on: Fds): Call => {
      const report = (message: string): void => this.report(on, at, message);
      return { name: name!, args, state, fds: on, assigned, env, search, report };
    };
    const input =
      name !== undefined && this.host.guard
        ? loneOutput(command.redirects, name, args, state.nounset)
        : undefined;
    const whole = input && (await this.whole(input, state, callOn, at));
    let redirected: Fds;
    try {
      redirected = command.redirects.length
        ? await this.redirect(command.redirects, state, fds, at, whole)
        : fds;
    } catch (error) {
      if (!(error instanceof RedirectFailed)) throw error;
      if (special && !this.bash) throw new Exit(2);
      state.status = this.bash ? 1 : 2;
      return;
    }
    if (name === undefined) {
      state.status = track.status;
      return;
    }
    try {
      if (whole) this.host.checkpoint?.();
      state.exit = exactExit(whole ? 0 : await this.host.run(callOn(redirected)));
    } finally {
      await this.settle(redirected, state, name);
    }
  }

  /** The fields of a `for`'s words. */
  private async words(words: readonly Word[], state: State, fds: Fds): Promise<string[]> {
    const fields: string[] = [];
    for (const word of this.bash ? words.flatMap(expandBraces) : words)
      for (const field of this.fields(word, await this.values(word, state, fds), state))
        fields.push(field);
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
  ): Promise<Fds> {
    const own = new Map(fds);
    try {
      await this.apply(redirects, own, state, fds, at, whole);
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
    for (const { op, fd, target } of redirects) {
      if (op === '<<' || op === '<<<') {
        const text = await this.text(target, state, fds);
        own.set(fd, textFd(op === '<<' ? text : `${text}\n`));
        continue;
      }
      const word = await this.target(target, state, fds, fail);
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
    state: State,
    fds: Fds,
    fail: (message: string) => never,
  ): Promise<string> {
    if (!this.bash) return this.text(target, state, fds);
    const fields: string[] = [];
    for (const word of expandBraces(target))
      fields.push(...this.fields(word, await this.values(word, state, fds), state));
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
    const reason = error instanceof VfsError ? strerror(error) : undefined;
    // Not an errno of open(2): the store's or the host's own refusal, in its words.
    if (!(error instanceof VfsError) || reason === error.code) {
      if (op === '<') throw error;
      this.writeFailed(fds, this.host.name, target, error);
      throw new RedirectFailed();
    }
    if (this.bash) return fail(`${target}: ${reason}`);
    const absent = error.code === 'ENOENT' || error.code === 'ENOTDIR';
    if (op === '<') return fail(`cannot open ${target}: ${absent ? 'No such file' : reason}`);
    return fail(`cannot create ${target}: ${absent ? 'Directory nonexistent' : reason}`);
  }

  /**
   * What each part of a word reads, left to right. Without a substitution it is known at once: a
   * command starts in the turn its line was submitted.
   */
  private values(
    { parts, at }: Word,
    state: State,
    fds: Fds,
    track?: { status: number },
  ): readonly string[] | Promise<readonly string[]> {
    const read = (part: Exclude<Part, { kind: 'substitution' }>): string =>
      part.kind === 'literal'
        ? part.text
        : (this.parameter(part.name, state) ?? this.unset(part.name, state, fds, at));
    if (!parts.some((part) => part.kind === 'substitution'))
      return parts.map((part) => read(part as Parameters<typeof read>[0]));
    return (async () => {
      const values: string[] = [];
      for (const part of parts)
        values.push(
          part.kind === 'substitution'
            ? await this.substitute(part.body, state, fds, track)
            : read(part),
        );
      return values;
    })();
  }

  /** A word as one text: an assignment, a `case` subject, a heredoc body. */
  private join(word: Word, values: readonly string[], state: State, assigns = false): string {
    return this.expand(word, values, state, false, assigns)
      .map((field) => field.value)
      .join('');
  }

  private async text(word: Word, state: State, fds: Fds): Promise<string> {
    return this.join(word, await this.values(word, state, fds), state);
  }

  /** A word's fields: split, then each a pathname pattern. */
  private fields(word: Word, values: readonly string[], state: State, assigns = false): string[] {
    const fields = this.expand(word, values, state, true, assigns);
    // A sh file refuses a pattern where it could expand (script-commands.ts, `expand`).
    if (this.file || state.noglob) return fields.map((field) => field.value);
    return fields.flatMap((field) => expandGlob(field, state.cwd, this.host.fs));
  }

  /** Quoted text stays whole, unquoted expansions split on IFS whitespace. */
  private expand(
    word: Word,
    values: readonly string[],
    state: State,
    split: boolean,
    assigns = false,
  ): Field[] {
    const fields: Field[] = [];
    let value = '';
    let pattern = '';
    let kept = false;
    /** The field before ended at a blank: a separator after it is the same one. */
    let blank = false;
    const end = (): void => {
      if (value !== '' || kept) fields.push({ value, pattern });
      value = '';
      pattern = '';
      kept = false;
    };
    const quoted = (text: string): void => {
      value += text;
      pattern += text.replace(/[^/]/gsu, '\\$&');
    };
    const plain = (text: string): void => {
      value += text;
      pattern += text;
    };
    const unquoted = (text: string): void => {
      if (!split) {
        plain(text);
        return;
      }
      const ifs = state.vars.get('IFS') ?? ' \t\n';
      if (this.file && ifs !== ' \t\n')
        throw new NotImplementedError(
          'shell.script.ifs',
          `field splitting on ${JSON.stringify(ifs)}`,
        );
      if (this.file && /[*?[]/u.test(text))
        throw new NotImplementedError('shell.script.pathname', word.raw);
      for (const char of text) {
        if (!ifs.includes(char)) {
          plain(char);
          continue;
        }
        const blanks = ' \t\n'.includes(char);
        if (value !== '' || kept) {
          end();
          blank = blanks;
        } else if (!blanks) {
          if (!blank) fields.push({ value: '', pattern: '' });
          blank = false;
        }
      }
    };
    const home = this.file ? undefined : state.vars.get('HOME');
    for (const [index, part] of word.parts.entries()) {
      if (part.kind === 'literal') {
        const last = index === word.parts.length - 1;
        if (part.quoted) quoted(part.text);
        else if (home === undefined) plain(part.text);
        // `~`'s text is quoted: no pattern in it.
        else
          for (const [i, text] of tildes(part.text, index === 0, last, assigns).entries()) {
            if (i > 0) quoted(home);
            plain(text);
          }
        kept ||= part.quoted;
        continue;
      }
      if (part.kind === 'parameter' && (part.name === '@' || part.name === '*')) {
        if (part.quoted && part.name === '*') {
          quoted(state.params.join((state.vars.get('IFS') ?? ' ').slice(0, 1)));
          kept = true;
          continue;
        }
        const [separator = ''] = state.vars.get('IFS') ?? ' ';
        if (this.bash && split && !part.quoted && separator) {
          // bash splits them as one text.
          unquoted(state.params.join(separator));
          continue;
        }
        for (const [i, param] of state.params.entries()) {
          if (i > 0) {
            if (!split) plain(this.bash && part.name === '@' ? ' ' : separator);
            else if (part.quoted) {
              kept = true;
              end();
            } else end();
          }
          if (part.quoted) {
            quoted(param);
            kept = true;
          } else unquoted(param);
        }
        continue;
      }
      const text = values[index]!;
      if (part.quoted) {
        quoted(text);
        kept = true;
      } else unquoted(text);
    }
    end();
    return fields;
  }

  /** `undefined`: unset, and `set -u` minds. */
  private parameter(name: string, state: State): string | undefined {
    if (name === '?') return String(state.status);
    if (name === '#') return String(state.params.length);
    if (name === '0') return this.host.name;
    const none = state.nounset && name !== '@' && name !== '*' ? undefined : '';
    if (/^\d+$/u.test(name)) return state.params[Number(name) - 1] ?? none;
    // A shell always has its cwd in PWD.
    return state.vars.get(name) ?? (name === 'PWD' ? state.cwd : none);
  }

  /** `set -u`: the line ends; an interactive shell goes on. */
  private unset(name: string, state: State, fds: Fds, at: number): never {
    const positional = this.bash && /^\d/u.test(name) ? '$' : '';
    const why = this.bash ? 'unbound variable' : 'parameter not set';
    this.report(fds, at, `${positional}${name}: ${why}`);
    const bash = state.inner || state.errexit ? 1 : 127;
    throw new Exit(this.bash ? bash : 2, false);
  }

  private async substitute(
    body: Program,
    state: State,
    fds: Fds,
    track?: { status: number },
  ): Promise<string> {
    // bash: `$(< file)` is the file.
    const only = body.length === 1 && body[0]!.stages.length === 1 ? body[0]!.stages[0] : undefined;
    const reads =
      this.bash &&
      only?.kind === 'simple' &&
      only.words.length + only.assignments.length === 0 &&
      only.redirects.length === 1 &&
      only.redirects[0]!.op === '<' &&
      only.redirects[0]!.fd === 0;
    const output = pipe();
    const exit = await this.subshell(async (own) => {
      // bash starts it without `set -e`; dash without the test around it.
      if (this.bash) own.errexit = false;
      else own.tested = false;
      const inner = new Map(fds).set(1, output.output);
      if (!reads) return this.list(body, own, inner, false);
      const chunk = await (await this.redirect(only.redirects, own, inner)).get(0)?.reader?.read();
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

/**
 * An unquoted text cut at each `~` that is a home directory: at the word's start, in an assignment
 * after its first `=` and each `:`; alone or before a `/`.
 */
function tildes(text: string, first: boolean, last: boolean, assigns: boolean): string[] {
  const out: string[] = [];
  let from = 0;
  for (const { index: at } of text.matchAll(/~/gu)) {
    const before = text.slice(0, at);
    const after = text[at + 1];
    const starts = assigns
      ? (first && /^[^=]*=$/u.test(before)) || before.endsWith(':')
      : first && at === 0;
    if (!starts || !(after === undefined ? last : after === '/' || (assigns && after === ':')))
      continue;
    out.push(text.slice(from, at));
    from = at + 1;
  }
  return [...out, text.slice(from)];
}

/** A checked case pattern (literal ASCII): quoted text literal, unquoted `*` and `?` match. */
function patternOf(word: Word): RegExp {
  let source = '';
  for (const part of word.parts) {
    const text = part.kind === 'literal' ? part.text : '';
    for (const c of text)
      source += part.quoted
        ? escapeRegExp(c)
        : c === '*'
          ? '.*'
          : c === '?'
            ? '.'
            : escapeRegExp(c);
  }
  return new RegExp(`^${source}$`, 's');
}
