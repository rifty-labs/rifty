/** What a (sub)shell owns, and the ways a running program leaves its place. */
import { NotImplementedError, shellCommandExitCode } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';
import { ArithmeticError, evaluate } from './arithmetic.ts';
import { type BashStart, ownArrayRefused, shellopts } from './bash-program.ts';
import { BashNumbers, COMPUTED, bashNumber, refuseKept } from './bash-variables.ts';
import type { Flag } from './builtin-options.ts';
import { Jobs } from './jobs.ts';
import { physicalCwd, reach } from './program-dirs.ts';
import type { Command, Source } from './script-tree.ts';
import type { ProcessExit } from './types.ts';

export const INT: ProcessExit = { code: null, signal: 'SIGINT' };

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
    /** How the program of `exec` ended, or the signal the shell died of: EXIT does not run. */
    readonly by?: ProcessExit,
    /** The `exit` command, not an error or `set -e`. */
    readonly typed = false,
  ) {}

  static raise(code: number): never {
    throw new Exit(code);
  }

  get exit(): ProcessExit {
    return this.by ?? { code: this.code & 255, signal: null };
  }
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
/** An indexed array; element 0 is also its scalar value in `vars`. */
interface Indexed {
  readonly values: Map<bigint, string>;
  /** One past the highest index ever set, until that one is unset. */
  next: bigint;
  /** Another state may read `values`: the first write copies them. */
  shared: boolean;
}
interface Variable {
  readonly array?: Indexed;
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

/** bash refuses to unset these, or makes them again. */
const STAYS =
  /^(?:_|BASH_(?:ARGC|ARGV|LINENO|SOURCE|VERSINFO)|BASHOPTS|E?UID|PIPESTATUS|PPID|SHELLOPTS)$/u;

export class State {
  /** The invoking shell's pid, unchanged in ( ) and substitutions. */
  pid: () => number = () => 1;
  owner: State = this;
  onExit: string | undefined;
  /** A bash subshell can list its parent's traps until it changes one. */
  inheritedTraps: Pick<State, 'onInt' | 'onExit'> | undefined;
  /** In ( ) bash keeps the enclosing EXIT's status for errors, but bare exit reads $?. */
  exitTrap: { status: number; active: boolean } | undefined;
  onInt: string | undefined;
  /** INT was ignored when this sh started: POSIX lets no trap change that. */
  deaf = false;
  pendingInt = false;
  /** The shell this is, or whose words it stands in to read. */
  self: State = this;
  /** The shell that waits for this subshell. */
  within: State | undefined;
  /** bash's ( ) or stage: a key that ends it runs its EXIT. A typed line's is a job of its own. */
  forked = false;
  /** bash but the interactive shell itself: see {@link waited}. */
  waits = false;
  /** The child it waited for died of INT. */
  childDied = false;
  /** The process it runs in: that one alone listens, and knows its innermost running subshell. */
  top: State = this;
  leaf: State = this;
  /** Those that reached a shell which does not ignore them. */
  keys = 0;
  /** A sh it runs in its own realm acts on INT: this process ends of the key after that one. */
  carries = false;
  /** Cuts the running command, unless a program under it has the key itself. */
  interrupt: (() => void) | undefined;
  /** A typed line's program runs, a job of its own: the key is not the shell's. */
  program = false;
  listen: ((listener: (() => void) | undefined) => void) | undefined;
  private hearing = false;
  get ignoresInt(): boolean {
    return this.deaf || this.onInt === '';
  }
  /** One of the running shells acts on INT or ignores it: the key does not just end the line. */
  get catchesInt(): boolean {
    for (let at: State | undefined = this.top.leaf; at; at = at.within)
      if (at.deaf || at.onInt !== undefined || (at.within && at.waits && (at.onExit || !at.forked)))
        return true;
    return false;
  }
  setTrap(on: 'onInt' | 'onExit', action: string | undefined): void {
    if (on === 'onExit' || !this.deaf) this[on] = action;
    this.top.listens();
  }
  /** Where its process's INT comes from; none: its run is over. */
  hear(listen: State['listen']): void {
    if (this.onInt === undefined) this.pendingInt = false;
    this.hearing = false;
    this.listen?.(undefined);
    this.listen = listen;
    this.listens();
  }
  /** A child it waited for ended. A bash without an action dies of INT only where the child did. */
  waited({ signal }: ProcessExit): void {
    this.childDied = signal === 'SIGINT';
    if (this.waits && this.onInt === undefined && !this.childDied) this.pendingInt = false;
  }
  /** A $( ) in its words ended. A key meanwhile ends a shell without an action: no command runs. */
  died(): void {
    if (!this.pendingInt || this.onInt !== undefined) return;
    this.pendingInt = false;
    this.childDied = false;
    throw new Exit(130, false, INT);
  }
  /** The interactive bash itself, if this is one. */
  get interactive(): boolean {
    return !this.within && !this.waits;
  }
  /** It runs no EXIT of a $( ) that a key ends with its child, unless a ( ) is around that. */
  get skipsExit(): boolean {
    let at: State | undefined = this.childDied ? this : undefined;
    while (at?.within && (!at.forked || at.sheds === 'stage')) at = at.within;
    return at?.interactive === true;
  }
  listens(): void {
    const hearing = this.catchesInt || this.carries;
    // Taken off and put back, it would miss a key between the two.
    if (hearing === this.hearing) return;
    this.hearing = hearing;
    this.listen?.(hearing ? () => this.receiveInt() : undefined);
  }
  carry(on: boolean): void {
    this.top.carries = on;
    this.top.listens();
  }
  /** The innermost shell and those that wait for it get one key. Each acts after its command. */
  receiveInt(): void {
    const { leaf, interrupt, program } = this.top;
    for (let at = program ? undefined : leaf; at; ) {
      if (!at.ignoresInt) at.pendingInt = true;
      const { forked, within }: State = at;
      at = forked && within?.interactive ? undefined : within;
    }
    if (leaf.ignoresInt) return;
    this.top.keys++;
    interrupt?.();
  }
  /** bash: `own` is a process of its own while it reads the redirects of what it will run. */
  async fork<T>(own: State, run: () => Promise<T>): Promise<T> {
    own.forked = own.waits = true;
    try {
      return await this.inside(own, run);
    } finally {
      own.self = this.self;
    }
  }
  /** Runs `own`, a subshell of this one. */
  async inside<T>(own: State, run: () => Promise<T>): Promise<T> {
    const { top } = this;
    own.self = own;
    own.within = this.self;
    const { leaf } = top;
    top.leaf = own;
    try {
      return await run();
    } finally {
      top.leaf = leaf;
      top.listens();
    }
  }

  exit: ProcessExit = { code: 0, signal: null };
  /** `set -e`, `-u`, `-a`, `-f`, `-x`, `-o pipefail`. */
  errexit = false;
  nounset = false;
  allexport = false;
  noglob = false;
  xtrace = false;
  pipefail = false;
  /** A bash program's: it exports `SHELLOPTS` and `BASHOPTS` as they are, not as given. */
  bash?: BashStart | undefined;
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
  /** Names `unset` took. */
  private readonly dropped = new Set<string>();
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
    // bash 5.3 on Linux; an inherited one stays.
    if (!this.vars.has('OSTYPE')) this.vars.set('OSTYPE', 'linux-gnu');
    this.readonly = new Set(uid === undefined ? ['PPID'] : [...ids, 'PPID']);
    return this;
  }

  private arrays = new Map<string, Indexed>();
  private writable(name: string, keep: boolean): Indexed {
    if (this.readonly.has(name)) throw new Unassignable(`${name}: readonly variable`);
    const old = keep ? this.arrays.get(name) : undefined;
    if (old && !old.shared) return old;
    const values = keep ? new Map(this.elements(name)) : new Map<bigint, string>();
    const array = { values, next: old?.next ?? BigInt(values.size), shared: false };
    this.arrays.set(name, array);
    return array;
  }
  /** An array form of a name bash holds itself without rifty having bash's value: refused by name. */
  checkArray(name: string): void {
    if (!this.gone(name) && ownArrayRefused(name, this.has(name), !this.bash))
      throw new NotImplementedError('shell.special-parameter', name);
  }
  /** A scalar is element 0. */
  elements(name: string): ReadonlyMap<bigint, string> {
    const array = this.arrays.get(name);
    if (array) return array.values;
    const scalar = this.get(name);
    return scalar === undefined ? new Map() : new Map([[0n, scalar]]);
  }
  isArray(name: string): boolean {
    return this.arrays.has(name);
  }
  /** An array without elements too. */
  has(name: string): boolean {
    return this.arrays.has(name) || this.vars.has(name);
  }
  /** A negative index counts back from one past the last. */
  index(name: string, n: bigint): bigint {
    const array = this.arrays.get(name);
    // A scalar has no element before 0.
    return n >= 0n || !array ? n : array.next + n;
  }
  unsetElement(name: string, index: bigint): void {
    const array = this.writable(name, true);
    if (!array.values.delete(index)) return;
    if (index === 0n) this.vars.delete(name);
    if (array.next === index + 1n) {
      array.next = 0n;
      for (const i of array.values.keys()) if (i >= array.next) array.next = i + 1n;
    }
  }
  /** `keep`: on top of the elements there are. */
  setArray(name: string, values: ReadonlyMap<bigint, string>, keep = false): void {
    const array = this.writable(name, keep);
    for (const [i, text] of values) {
      array.values.set(i, text);
      if (i >= array.next) array.next = i + 1n;
    }
    const first = array.values.get(0n);
    if (first === undefined) this.vars.delete(name);
    else this.vars.set(name, first);
  }

  /** `undefined`: unset. */
  get(name: string, index?: bigint): string | undefined {
    if (index !== undefined) return this.elements(name).get(this.index(name, index));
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

  assign(name: string, value: string, index?: bigint): void {
    if (!this.outer?.own.has(name)) this.outer?.state.assign(name, value, index);
    this.set(name, value, index);
  }
  /** Here only: a command's own assignment. */
  set(name: string, value: string, index?: bigint): void {
    if (this.readonly.has(name)) throw new Unassignable(`${name}: readonly variable`);
    if (index !== undefined || this.arrays.has(name)) {
      const i = this.index(name, index ?? 0n);
      if (i < 0n) throw new Unassignable(`${name}[${index}]: bad array subscript`);
      this.setArray(name, new Map([[i, value]]), true);
    } else if (this.computed.has(name)) this.give(name, value);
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
    const array = this.arrays.get(name);
    if (array) array.shared = true;
    return { value: this.vars.get(name), exported, computed, array };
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
    this.arrays.delete(name);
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
    const known = holder !== undefined || this.has(name) || this.computed.has(name);
    if (!holder) this.dropped.add(name);
    if (!holder || holder === this.called.at(-1)) {
      this.plain(name);
      this.arrays.delete(name);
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

  /** The line itself left it unset, by `unset` or as a function's own: bash holds it no more. */
  gone(name: string): boolean {
    if (STAYS.test(name)) return false;
    const own = this.upTo(({ assigned, hidden }) => !assigned && hidden.has(name));
    // bash takes no `local GROUPS`.
    return this.dropped.has(name) || (own.length > 0 && name !== 'GROUPS');
  }

  private restore(hidden: Iterable<readonly [string, Variable]>): void {
    for (const [name, { value, exported, computed, array }] of hidden) {
      if (array) this.arrays.set(name, array);
      else this.arrays.delete(name);
      if (computed) this.computed = new Set([...this.computed, name]);
      if (value === undefined) this.vars.delete(name);
      else this.vars.set(name, value);
      if (exported) this.exported.add(name);
      else this.exported.delete(name);
    }
  }

  /**
   * A command's own assignments, in force and exported while it runs; a name gone from `assigned`
   * by then stays, and all where the shell `ends` there.
   */
  async lend<T>(
    assigned: ReadonlyMap<string, string>,
    run: () => T | Promise<T>,
    ends: (error: Exit) => boolean = () => false,
  ): Promise<T> {
    // `X=1 command eval …`: in force already.
    if (assigned.size === 0 || this.frame?.assigned === assigned) return run();
    let ended = false;
    const hidden = new Map([...assigned.keys()].map((name) => [name, this.variable(name)]));
    this.frame = { assigned, hidden, outer: this.frame };
    for (const [name, value] of assigned) {
      this.plain(name);
      this.arrays.delete(name);
      this.vars.set(name, value);
      this.exported.add(name);
    }
    try {
      return await run();
    } catch (error) {
      ended = error instanceof Exit && ends(error);
      throw error;
    } finally {
      const { hidden: left, outer } = this.frame!;
      this.frame = outer;
      if (!ended) this.restore([...left].filter(([name]) => assigned.has(name)));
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
    bash: boolean,
  ): Promise<void> {
    const { params: before, loops, running } = this;
    // EXIT runs where the shell ended: the function's variables are there, in bash `$1` too.
    const ends = (error: Exit): boolean => !bash || error.typed;
    const body = async (): Promise<void> => {
      const frame: Frame = { hidden: new Map(), outer: this.frame };
      Object.assign(this, { params, loops: 0, frame, running: name });
      let left = false;
      try {
        await this.returning(run);
      } catch (error) {
        left = error instanceof Exit && ends(error);
        throw error;
      } finally {
        const { hidden, options, outer } = this.frame!;
        if (!left) this.restore(hidden);
        const back = left && bash ? this.params : before;
        Object.assign(this, { params: back, loops, frame: outer, running }, options);
      }
    };
    await this.lend(assigned, body, ends);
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

  /**
   * `here`: in the shell's own process, its random numbers and jobs the shell's. `alongside`: it
   * runs while this one goes on (`&`), so this one copies an array it writes too.
   */
  clone(here = false, alongside = false): State {
    const { vars, exported, cwd, params, jobs } = this;
    const own = new State(new Map(vars), new Set(exported), cwd, params, here ? jobs : jobs.copy());
    for (const [name, each] of this.functions) own.functions.set(name, each);
    for (const name of this.dropped) own.dropped.add(name);
    const { exit, tested, loops, returns, running, depth, level, frame, options } = this;
    const { owner, top, self, deaf, bash } = this;
    Object.assign(own, { owner, top, self, deaf, bash });
    if (here || this.onInt === '') own.onInt = this.onInt;
    if (here || this.onExit === '') own.onExit = this.onExit;
    own.inheritedTraps = this.inheritedTraps;
    if (!here && !own.inheritedTraps && (this.onExit || this.onInt))
      own.inheritedTraps = { onExit: this.onExit, onInt: this.onInt };
    if (this.exitTrap) own.exitTrap = here ? this.exitTrap : { ...this.exitTrap, active: false };
    for (const [name, array] of this.arrays) {
      own.arrays.set(name, { ...array, shared: true });
      if (alongside) array.shared = true;
    }
    own.computed = this.computed;
    own.numbers = here ? this.numbers : this.numbers?.fork();
    own.readonly = this.readonly;
    return Object.assign(
      own,
      { exit, tested, loops, returns, running, depth, level, frame, inner: true },
      options,
    );
  }

  private kept(name: string, bash: BashStart): string | undefined {
    if (name === 'SHELLOPTS') return shellopts(this.options, bash);
    return name === 'BASHOPTS' ? bash.bashopts : this.vars.get(name);
  }

  env(extra: Iterable<readonly [string, string]> = []): Record<string, string> {
    const own: (readonly [string, string])[] = [];
    for (const name of this.exported) {
      const value = this.bash ? this.kept(name, this.bash) : this.vars.get(name);
      // bash exports no array.
      if (value !== undefined && !this.arrays.has(name)) own.push([name, value]);
    }
    // Defines each: a variable can be named `__proto__`.
    return Object.fromEntries([...own, ...extra]);
  }
}

/** Ctrl+C: the whole line ends; `exit`: how the command it cut ended. */
export class Interrupted {
  constructor(readonly exit: ProcessExit = { code: null, signal: 'SIGINT' }) {}
}

/** How what left `own` ended it; none: that is no end of a shell. */
export function endOf(left: unknown, own: State): ProcessExit | undefined {
  if (left instanceof Exit) return left.exit;
  if (left instanceof Return) return { code: left.code & 255, signal: null };
  return left instanceof Jump ? own.ended : undefined;
}
