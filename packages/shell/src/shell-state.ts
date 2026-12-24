/** What a (sub)shell owns, and the ways a running program leaves its place. */
import { shellCommandExitCode } from '@riftydev/io/internal/primitives';
import { ArithmeticError, evaluate } from './arithmetic.ts';
import { BashNumbers, COMPUTED, bashNumber, refuseKept } from './bash-variables.ts';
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

/** An assignment the shell does not make; the message is its diagnostic. */
export class Unassignable extends Error {}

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

  /**
   * A builtin's own assignments, in force until the returned call takes them back; a name gone from
   * `assigned` by then stays.
   */
  lend(assigned: ReadonlyMap<string, string>): () => void {
    const before = [...assigned.keys()].map(
      (name) => [name, this.vars.get(name), this.exported.has(name)] as const,
    );
    const { computed } = this;
    for (const [name, value] of assigned) {
      this.plain(name);
      this.vars.set(name, value);
    }
    return () => {
      this.computed = new Set([
        ...this.computed,
        ...[...computed].filter((name) => assigned.has(name)),
      ]);
      for (const [name, value, exported] of before) {
        if (!assigned.has(name)) continue;
        if (value === undefined) this.vars.delete(name);
        else this.vars.set(name, value);
        if (exported) this.exported.add(name);
        else this.exported.delete(name);
      }
    };
  }

  /** `here`: in the shell's own process, its random numbers the shell's. */
  clone(here = false): State {
    const { vars, exported, cwd, params, jobs } = this;
    const own = new State(new Map(vars), new Set(exported), cwd, params, new Jobs(jobs));
    const { exit, errexit, nounset, allexport, noglob, pipefail, tested, loops } = this;
    const flags = { exit, errexit, nounset, allexport, noglob, pipefail, tested, loops };
    own.computed = this.computed;
    own.numbers = here ? this.numbers : this.numbers?.fork();
    own.readonly = this.readonly;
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
