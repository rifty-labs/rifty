/** What a (sub)shell owns, and the ways a running program leaves its place. */
import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';
import { ArithmeticError, evaluate } from './arithmetic.ts';
import { BashNumbers, COMPUTED, bashNumber, refuseKept } from './bash-variables.ts';
import type { Flag } from './builtin-options.ts';
import type { ChildCommandFound } from './exec-commands.ts';
import { Jobs } from './jobs.ts';
import { physicalCwd, reach } from './program-dirs.ts';
import type { Command, Source } from './script-tree.ts';
import type { ProcessExit } from './types.ts';

/** What a shell started with `given` has: its own `PWD`, and `OLDPWD`, are its programs' too. */
export function inherited(
  given: { readonly env: Readonly<Record<string, string>>; readonly cwd: string },
  bash: boolean,
  fs: () => FsSync,
) {
  const { PWD = '', OLDPWD, ...rest } = given.env;
  const at = (path: string) => physicalCwd(fs(), path);
  const isCwd = (path: string) => path.startsWith('/') && at(path) === at(given.cwd);
  // An inherited `PWD` stays, as it is written, when it names the cwd. That is getcwd's to dash; bash's
  // `pwd` has the normalized one.
  const isKept = isCwd(PWD);
  const logical = bash ? normalizePath(PWD) : PWD;
  const cwd = isKept && isCwd(logical) ? logical : bash ? given.cwd : at(given.cwd);
  const isOld = bash ? OLDPWD && reach(fs(), cwd, OLDPWD).kind === 'dir' : OLDPWD !== undefined;
  const env: Record<string, string> = {
    ...rest,
    PWD: isKept ? PWD : cwd,
    ...(isOld && { OLDPWD }),
  };
  return { cwd, env, exported: [...Object.keys(env), ...(bash ? ['OLDPWD'] : [])] };
}

/** `exit`, or an error that ends the (sub)shell. */
export class Exit {
  constructor(
    readonly code: number,
    /** False: an error; only the line ends, an interactive shell goes on. */
    readonly ends = true,
    /** How the program `exec` ran ended, when not by a status. */
    readonly by?: ProcessExit,
  ) {}

  get exit(): ProcessExit {
    return this.by ?? { code: this.code & 255, signal: null };
  }
}

/** `exec` in a process of the shell's own: this program takes it. */
export class Replaced {
  constructor(
    readonly program: ChildCommandFound,
    readonly argv: readonly string[],
    readonly at: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
  ) {}
}

/** `break n` / `continue n`: leaves `levels` loops, or its subshell. */
export class Jump {
  constructor(
    readonly kind: 'break' | 'continue',
    readonly levels: number,
  ) {}
}

/** `return`: leaves the function or the file `.` reads, else its subshell. */
export class Return {
  constructor(readonly code: number) {}
}

export interface ShellFunction {
  readonly body: Command;
  readonly source: Source;
}
/** Variables as they were outside. */
type Saved = ReadonlyMap<string, Variable>;
interface Variable {
  readonly value: string | undefined;
  readonly exported: boolean;
  /** One of `numbers`. */
  readonly computed: boolean;
}
/** A running function, or a running command's own assignments. */
interface Frame {
  /** The command's; a function has none. */
  readonly assigned?: ReadonlyMap<string, string>;
  /** The variables it has its own of. */
  readonly hidden: Saved;
  /** `local -`. */
  readonly options?: Options;
  readonly outer?: Frame | undefined;
}
type Options = Pick<State, Flag>;
/** An assignment the shell does not make; the message is its diagnostic. */
export class Unassignable extends Error {}

export class State {
  exit: ProcessExit = { code: 0, signal: null };
  /** `set -e`, `-u`, `-a`, `-f`, `-x`, `-o pipefail`. */
  errexit = false;
  nounset = false;
  allexport = false;
  noglob = false;
  xtrace = false;
  pipefail = false;
  /** Under a condition, `!` or a list's left side: `set -e` waits. */
  tested = false;
  /** Loops around the running command. */
  loops = 0;
  readonly functions = new Map<string, ShellFunction>();
  /** The innermost. */
  private frame?: Frame | undefined;
  /** bash's `$FUNCNAME`: the running function, `source` in a file one reads. */
  running?: string;
  /** Functions, and files `.` reads, around the running command. */
  returns = 0;
  /** What `set -x` in bash repeats `PS4`'s first character by: substitutions, `eval`s, files. */
  level = 1;
  /** Calls, files and `eval`s, each inside the one before. */
  depth = 0;
  /** A subshell, not the shell itself. */
  inner = false;
  /** Made for one command, a pipeline's stage or a job: its redirects are read before it is `inner`. */
  alone = false;
  /** Its one command's words are read with the shell's jobs, then it runs without them. */
  sheds?: 'stage' | 'job' | undefined;
  /** The shell whose command's assignments are being read: `${x:=…}` and `$((x = …))` set it there too, but for the names in `own`. */
  outer?: { readonly state: State; readonly own: ReadonlySet<string> };
  /** Read from `numbers`, not `vars`. */
  private computed: ReadonlySet<string> = new Set();
  private numbers?: BashNumbers;
  readonly: ReadonlySet<string> = new Set();
  constructor(
    readonly vars: Map<string, string>,
    readonly exported: Set<string>,
    public cwd: string,
    public params: readonly string[] = [],
    readonly jobs = new Jobs(),
  ) {}

  /** `cd`. */
  move(path: string, bash: boolean): void {
    const from = this.vars.get('PWD') ?? (bash ? undefined : this.cwd);
    if (from === undefined) this.vars.delete('OLDPWD');
    else this.vars.set('OLDPWD', from);
    this.vars.set('PWD', path);
    if (!bash) this.exported.add('OLDPWD').add('PWD');
    this.cwd = path;
  }

  /** The variables bash keeps itself, a terminal's shell among them; `uid`: whose it is. */
  keep(uid?: number): this {
    this.computed = new Set(COMPUTED);
    this.numbers = new BashNumbers();
    // An inherited `SECONDS` goes on, an inherited `UID` is an ordinary variable.
    this.numbers.count(this.vars.get('SECONDS') ?? '');
    for (const name of ['RANDOM', 'EPOCHSECONDS']) this.vars.delete(name);
    const ids = ['UID', 'EUID'].filter((name) => !this.vars.has(name));
    if (uid !== undefined) for (const name of ids) this.vars.set(name, String(uid));
    this.readonly = new Set(uid === undefined ? ['PPID'] : [...ids, 'PPID']);
    return this;
  }

  /** `undefined`: unset. */
  get(name: string): string | undefined {
    if (!this.computed.has(name)) return this.vars.get(name);
    const value = this.numbers!.read(name);
    if (name === 'RANDOM') this.vars.set(name, value);
    return value;
  }

  /** `name` is an ordinary variable from here on. */
  plain(name: string): void {
    if (!this.computed.has(name)) return;
    this.computed = new Set([...this.computed].filter((each) => each !== name));
    this.vars.delete(name);
  }

  /** The text of `name+=value`. */
  appended(name: string, value: string): string {
    const before = this.vars.get(name);
    if (!this.computed.has(name)) return (before ?? '') + value;
    // Integers to bash.
    return name === 'RANDOM'
      ? `${before ?? 0} + (${value || 0})`
      : String(BigInt(this.get(name)!) + (bashNumber(value) ?? 0n));
  }

  /** `$?`. */
  get status(): number {
    return shellCommandExitCode(this.exit);
  }
  set status(code: number) {
    this.exit = { code, signal: null };
  }

  /** How the (sub)shell ends: dash keeps a `return 256` whole until then. */
  get ended(): ProcessExit {
    const { code } = this.exit;
    return code !== null && code > 255 ? { code: code & 255, signal: null } : this.exit;
  }

  /** `!`. */
  negate(): void {
    this.status = this.status === 0 ? 1 : 0;
  }

  assign(name: string, value: string): void {
    if (!this.outer?.own.has(name)) this.outer?.state.assign(name, value);
    this.set(name, value);
  }
  /** Here only: a command's own assignment. */
  set(name: string, value: string): void {
    if (this.readonly.has(name)) throw new Unassignable(`${name}: readonly variable`);
    if (this.computed.has(name)) this.give(name, value);
    else {
      this.vars.set(name, value);
      if (this.allexport) this.exported.add(name);
    }
  }
  private give(name: string, value: string): void {
    if (name === 'EPOCHSECONDS') return;
    if (name === 'SECONDS') {
      this.numbers!.count(value);
      this.vars.set(name, value);
      return;
    }
    try {
      const variables = {
        get: (from: string) => {
          const number = this.get(from);
          refuseKept(from, number);
          return number;
        },
        set: (to: string, text: string) => this.assign(to, text),
      };
      const seed = evaluate(value, true, variables);
      this.numbers!.sow(seed);
      this.vars.set(name, String(seed));
    } catch (error) {
      throw error instanceof ArithmeticError ? new Unassignable(error.message) : error;
    }
  }

  /** `export name`: a computed one's number of now. */
  export(name: string): void {
    this.exported.add(name);
    if (this.computed.has(name)) this.vars.set(name, this.get(name)!);
  }

  /** The frames from the innermost to the first that is `such`, it the last. */
  private upTo(such: (frame: Frame) => boolean): readonly Frame[] {
    const path: Frame[] = [];
    for (let at = this.frame; at; at = at.outer) {
      path.push(at);
      if (such(at)) return path;
    }
    return [];
  }
  private get called(): readonly Frame[] {
    return this.upTo(({ assigned }) => !assigned);
  }
  /** Subshells share frames: a changed one is another. */
  private change(path: readonly Frame[], to: Partial<Frame>): void {
    const changed = { ...path.at(-1)!, ...to };
    const inner = path.slice(0, -1);
    this.frame = inner.reduceRight<Frame>((outer, each) => ({ ...each, outer }), changed);
  }

  get inFunction(): boolean {
    return this.called.length > 0;
  }

  private variable(name: string): Variable {
    const [exported, computed] = [this.exported.has(name), this.computed.has(name)];
    return { value: this.vars.get(name), exported, computed };
  }

  /** `local name`; true: a new one, which bash starts unset. */
  local(name: string): boolean {
    const { called } = this;
    const holder = this.upTo(({ hidden }) => hidden.has(name));
    // Its own already, or that of an assignment inside it: `X=1 eval 'local X'`.
    if (holder.length > 0 && holder.length <= called.length) return false;
    const { hidden } = called.at(-1)!;
    this.change(called, { hidden: new Map(hidden).set(name, this.variable(name)) });
    this.plain(name);
    // The value of `X=1 f` is `local X`'s too.
    return !holder.at(-1)?.assigned;
  }

  /**
   * bash's `unset name`: the running function's own stays its own; a caller's, or a command's
   * assignment, is gone, and what it hid is back. False: no such variable.
   */
  unset(name: string): boolean {
    const path = this.upTo(({ hidden }) => hidden.has(name));
    const holder = path.at(-1);
    const known = holder !== undefined || this.vars.has(name) || this.computed.has(name);
    if (!holder || holder === this.called.at(-1)) {
      this.plain(name);
      this.vars.delete(name);
      this.exported.delete(name);
      return known;
    }
    const hidden = new Map(holder.hidden);
    this.restore([[name, hidden.get(name)!]]);
    hidden.delete(name);
    this.change(path, { hidden });
    return true;
  }

  private restore(hidden: Iterable<readonly [string, Variable]>): void {
    for (const [name, { value, exported, computed }] of hidden) {
      if (computed) this.computed = new Set([...this.computed, name]);
      if (value === undefined) this.vars.delete(name);
      else this.vars.set(name, value);
      if (exported) this.exported.add(name);
      else this.exported.delete(name);
    }
  }

  /**
   * A command's own assignments, in force and exported while it runs; a name gone from `assigned`
   * by then stays.
   */
  async lend<T>(assigned: ReadonlyMap<string, string>, run: () => T | Promise<T>): Promise<T> {
    // `X=1 command eval …`: in force already.
    if (assigned.size === 0 || this.frame?.assigned === assigned) return run();
    const hidden = new Map([...assigned.keys()].map((name) => [name, this.variable(name)]));
    this.frame = { assigned, hidden, outer: this.frame };
    for (const [name, value] of assigned) {
      this.plain(name);
      this.vars.set(name, value);
      this.exported.add(name);
    }
    try {
      return await run();
    } finally {
      const { hidden: left, outer } = this.frame!;
      this.frame = outer;
      this.restore([...left].filter(([name]) => assigned.has(name)));
    }
  }

  /** `local -`: the options too. */
  localOptions(): void {
    const { called } = this;
    if (!called.at(-1)!.options) this.change(called, { options: this.options });
  }

  private get options(): Options {
    const { errexit, nounset, allexport, noglob, xtrace, pipefail } = this;
    return { errexit, nounset, allexport, noglob, xtrace, pipefail };
  }

  /** A function's call. */
  async call(
    name: string,
    params: readonly string[],
    assigned: ReadonlyMap<string, string>,
    run: () => Promise<void>,
  ): Promise<void> {
    const { params: before, loops, running } = this;
    await this.lend(assigned, async () => {
      const frame: Frame = { hidden: new Map(), outer: this.frame };
      Object.assign(this, { params, loops: 0, frame, running: name });
      try {
        await this.returning(run);
      } finally {
        const { hidden, options, outer } = this.frame!;
        this.restore(hidden);
        Object.assign(this, { params: before, loops, frame: outer, running }, options);
      }
    });
  }

  /** `return` ends `run`. */
  async returning(run: () => Promise<void>): Promise<void> {
    this.returns++;
    try {
      await run();
    } catch (error) {
      if (!(error instanceof Return)) throw error;
      this.status = error.code;
    } finally {
      this.returns--;
    }
  }

  /** A pipeline's stage or a job lists no job of its shell; a simple command's words still do. */
  shed(as: 'stage' | 'job', command: { readonly kind: string } | undefined): void {
    if (command?.kind === 'simple') this.sheds = as;
    else this.jobs.clear();
  }

  /** `here`: in the shell's own process, its random numbers and jobs the shell's. */
  clone(here = false): State {
    const { vars, exported, cwd, params, jobs } = this;
    const own = new State(new Map(vars), new Set(exported), cwd, params, here ? jobs : jobs.copy());
    for (const [name, each] of this.functions) own.functions.set(name, each);
    const { exit, tested, loops, returns, running, depth, level, frame, options } = this;
    own.computed = this.computed;
    own.numbers = here ? this.numbers : this.numbers?.fork();
    own.readonly = this.readonly;
    return Object.assign(
      own,
      { exit, tested, loops, returns, running, depth, level, frame, inner: true },
      options,
    );
  }

  env(extra: Iterable<readonly [string, string]> = []): Record<string, string> {
    const own: (readonly [string, string])[] = [];
    for (const name of this.exported) {
      const value = this.vars.get(name);
      if (value !== undefined) own.push([name, value]);
    }
    // Defines each: a variable can be named `__proto__`.
    return Object.fromEntries([...own, ...extra]);
  }
}

/** Ctrl+C: the whole line ends; `exit`: how the command it cut ended. */
export class Interrupted {
  constructor(readonly exit: ProcessExit = { code: null, signal: 'SIGINT' }) {}
}
