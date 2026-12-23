/** What a (sub)shell owns, and the ways a running program leaves its place. */
import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { Flag } from './builtin-options.ts';
import type { ChildCommandFound } from './exec-commands.ts';
import type { Command, Source } from './script-tree.ts';
import type { ProcessExit } from './types.ts';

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
type Saved = Map<string, { readonly value: string | undefined; readonly exported: boolean }>;
/** What a running function made its own. */
interface Frame {
  readonly locals: Saved;
  /** `local -`. */
  options?: Options;
}
type Options = Pick<State, Flag>;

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
  /** The running function's. */
  private frame?: Frame;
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
  /** The shell whose command's assignments are being read: `${x:=…}` and `$((x = …))` set it there too, but for the names in `own`. */
  outer?: { readonly state: State; readonly own: ReadonlySet<string> };
  constructor(
    readonly vars: Map<string, string>,
    readonly exported: Set<string>,
    public cwd: string,
    public params: readonly string[] = [],
  ) {}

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
    this.vars.set(name, value);
    if (this.allexport) this.exported.add(name);
  }

  get inFunction(): boolean {
    return this.frame !== undefined;
  }

  /** Makes the variable the running function's own; false: it is already. */
  local(name: string): boolean {
    return this.save(this.frame!.locals, name);
  }

  private save(to: Saved, name: string): boolean {
    if (to.has(name)) return false;
    to.set(name, { value: this.vars.get(name), exported: this.exported.has(name) });
    return true;
  }

  private hold(assigned: ReadonlyMap<string, string>, saved: Saved): void {
    for (const [name, value] of assigned) {
      this.save(saved, name);
      this.vars.set(name, value);
      this.exported.add(name);
    }
  }

  private restore(saved: Saved): void {
    for (const [name, { value, exported }] of saved) {
      if (value === undefined) this.vars.delete(name);
      else this.vars.set(name, value);
      if (exported) this.exported.add(name);
      else this.exported.delete(name);
    }
  }

  /**
   * A builtin's own assignments, in force and exported until the returned call takes them back; a
   * name gone from `assigned` by then stays.
   */
  lend(assigned: ReadonlyMap<string, string>): () => void {
    const saved: Saved = new Map();
    this.hold(assigned, saved);
    return () => this.restore(new Map([...saved].filter(([name]) => assigned.has(name))));
  }

  /** `local -`: the options too. */
  localOptions(): void {
    this.frame!.options ??= this.options;
  }

  private get options(): Options {
    const { errexit, nounset, allexport, noglob, xtrace, pipefail } = this;
    return { errexit, nounset, allexport, noglob, xtrace, pipefail };
  }

  /** A function's call. */
  async call(
    params: readonly string[],
    assigned: ReadonlyMap<string, string>,
    run: () => Promise<void>,
  ): Promise<void> {
    const { params: outer, loops, frame } = this;
    const own: Frame = { locals: new Map() };
    Object.assign(this, { params, loops: 0, frame: own });
    this.hold(assigned, own.locals);
    try {
      await this.returning(run);
    } finally {
      this.restore(own.locals);
      Object.assign(this, { params: outer, loops, frame }, own.options);
    }
  }

  /** `return` ends `run`: true if one did. */
  async returning(run: () => Promise<void>): Promise<boolean> {
    this.returns++;
    try {
      await run();
      return false;
    } catch (error) {
      if (!(error instanceof Return)) throw error;
      this.status = error.code;
      return true;
    } finally {
      this.returns--;
    }
  }

  clone(): State {
    const own = new State(new Map(this.vars), new Set(this.exported), this.cwd, this.params);
    for (const [name, each] of this.functions) own.functions.set(name, each);
    const { exit, tested, loops, returns, depth, level, options } = this;
    const frame = this.frame && { ...this.frame, locals: new Map(this.frame.locals) };
    return Object.assign(
      own,
      { exit, tested, loops, returns, depth, level, frame, inner: true },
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
