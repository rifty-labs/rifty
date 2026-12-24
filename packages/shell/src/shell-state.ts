/** What a (sub)shell owns, and the ways a running program leaves its place. */
import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { Flag } from './builtin-options.ts';
import type { Command, Source } from './script-tree.ts';
import type { ProcessExit } from './types.ts';

/** `exit`, or an error that ends the (sub)shell. */
export class Exit {
  constructor(
    readonly code: number,
    /** False: an error; only the line ends, an interactive shell goes on. */
    readonly ends = true,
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
    return { value: this.vars.get(name), exported: this.exported.has(name) };
  }

  /** `local name`; true: a new one, which bash starts unset. */
  local(name: string): boolean {
    const { called } = this;
    const holder = this.upTo(({ hidden }) => hidden.has(name));
    // Its own already, or that of an assignment inside it: `X=1 eval 'local X'`.
    if (holder.length > 0 && holder.length <= called.length) return false;
    const { hidden } = called.at(-1)!;
    this.change(called, { hidden: new Map(hidden).set(name, this.variable(name)) });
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
    const known = holder !== undefined || this.vars.has(name);
    if (!holder || holder === this.called.at(-1)) {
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
    for (const [name, { value, exported }] of hidden) {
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

  clone(): State {
    const own = new State(new Map(this.vars), new Set(this.exported), this.cwd, this.params);
    for (const [name, each] of this.functions) own.functions.set(name, each);
    const { exit, tested, loops, returns, running, depth, level, frame, options } = this;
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
