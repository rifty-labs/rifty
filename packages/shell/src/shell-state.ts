/** What a (sub)shell owns, and the ways a running program leaves its place. */
import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import { Jobs } from './jobs.ts';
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

export class State {
  exit: ProcessExit = { code: 0, signal: null };
  /** `set -e`, `-u`, `-a`, `-f`, `-o pipefail`. */
  errexit = false;
  nounset = false;
  allexport = false;
  noglob = false;
  pipefail = false;
  /** Under a condition, `!` or a list's left side: `set -e` waits. */
  tested = false;
  /** Loops around the running command. */
  loops = 0;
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
    readonly jobs = new Jobs(),
  ) {}

  /** `$?`. */
  get status(): number {
    return shellCommandExitCode(this.exit);
  }
  set status(code: number) {
    this.exit = { code, signal: null };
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

  /**
   * A builtin's own assignments, in force until the returned call takes them back; a name gone from
   * `assigned` by then stays.
   */
  lend(assigned: ReadonlyMap<string, string>): () => void {
    const before = [...assigned.keys()].map(
      (name) => [name, this.vars.get(name), this.exported.has(name)] as const,
    );
    for (const [name, value] of assigned) this.vars.set(name, value);
    return () => {
      for (const [name, value, exported] of before) {
        if (!assigned.has(name)) continue;
        if (value === undefined) this.vars.delete(name);
        else this.vars.set(name, value);
        if (exported) this.exported.add(name);
        else this.exported.delete(name);
      }
    };
  }

  clone(): State {
    const { vars, exported, cwd, params, jobs } = this;
    const own = new State(new Map(vars), new Set(exported), cwd, params, new Jobs(jobs));
    const { exit, errexit, nounset, allexport, noglob, pipefail, tested, loops } = this;
    const flags = { exit, errexit, nounset, allexport, noglob, pipefail, tested, loops };
    return Object.assign(own, flags, { inner: true });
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
