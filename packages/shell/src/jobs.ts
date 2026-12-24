/**
 * The jobs a (sub)shell started with `&`: their numbers and marks, `%n`, and how `jobs` and the
 * notices print them (bash 5.3, dash 0.5.12).
 */
import {
  type ProcessExit,
  SIGNALS,
  type SignalName,
  shellCommandExitCode,
} from '@riftydev/io/internal/primitives';

export interface Job {
  readonly pid: number;
  readonly command: string;
  /** Resolves once {@link exit} is set. */
  readonly done: Promise<void>;
  exit?: ProcessExit;
  /** Waited for: the next `&` takes it off the list. */
  told?: boolean;
}

const DESCRIPTIONS: Readonly<Record<number, string>> = Object.fromEntries(
  [
    'Hangup',
    'Interrupt',
    'Quit',
    'Illegal instruction',
    'Trace/breakpoint trap',
    'Aborted',
    'Bus error',
    'Floating point exception',
    'Killed',
    'User defined signal 1',
    'Segmentation fault',
    'User defined signal 2',
    'Broken pipe',
    'Alarm clock',
    'Terminated',
    'Stack fault',
    'Child exited',
    'Continued',
    'Stopped (signal)',
    'Stopped',
    'Stopped (tty input)',
    'Stopped (tty output)',
    'Urgent I/O condition',
    'CPU time limit exceeded',
    'File size limit exceeded',
    'Virtual timer expired',
    'Profiling timer expired',
    'Window changed',
    'I/O possible',
    'Power failure',
    'Bad system call',
  ].map((text, index) => [index + 1, text]),
);

export const describe = (signal: SignalName): string => DESCRIPTIONS[SIGNALS[signal]]!;

export class Jobs {
  /** By number. */
  readonly #jobs = new Map<number, Job>();
  /** The statuses `wait` still knows by pid once a job is off the list. */
  readonly #told = new Map<number, ProcessExit>();
  #current: Job | undefined;
  #previous: Job | undefined;
  #outer: Jobs | undefined;
  /** `$!`. */
  last: number | undefined;

  /** `outer`: of the shell a subshell was forked from; it lists those jobs, and waits for its own. */
  constructor(outer?: Jobs) {
    this.#outer = outer;
    this.last = outer?.last;
  }

  /** Its number. */
  add(job: Job): number {
    for (const old of this.own()) if (old.told) this.drop(old);
    const id = Math.max(0, ...this.#jobs.keys()) + 1;
    this.#previous = this.own()
      .filter((old) => !old.exit)
      .at(-1);
    this.#jobs.set(id, job);
    this.#current = job;
    this.last = job.pid;
    return id;
  }

  own(): readonly Job[] {
    return [...this.#jobs.values()];
  }

  /** What `jobs` lists: in a bash pipeline or `$()` without jobs of its own, its shell's. */
  seen(bash: boolean): Jobs {
    return !bash || this.#jobs.size > 0 || !this.#outer ? this : this.#outer.seen(bash);
  }

  /** A `( )`: it lists its own only. */
  detach(): void {
    this.#outer = undefined;
  }

  /** It is off the list; `wait <pid>` still answers unless `forgotten`. */
  drop(job: Job, forgotten = false): void {
    if (job.exit && !forgotten) this.#told.set(job.pid, job.exit);
    for (const [id, each] of this.#jobs) if (each === job) this.#jobs.delete(id);
    if (job !== this.#current && job !== this.#previous) return;
    const running = this.own().filter((each) => !each.exit);
    if (job === this.#current) this.#current = this.#previous?.exit ? undefined : this.#previous;
    this.#current ??= running.at(-1);
    this.#previous = running.filter((each) => each !== this.#current).at(-1);
  }

  exitOf(pid: number): ProcessExit | undefined {
    return this.#told.get(pid);
  }

  byPid(pid: number): Job | undefined {
    return this.own().find((job) => job.pid === pid);
  }

  /** `%n`, `%%`, `%+`, `%-` (bash: `%+` without a previous one), `%name`, `%?text`. */
  find(spec: string, bash: boolean): Job | 'none' | 'ambiguous' {
    const text = spec.slice(1);
    if (text === '' || text === '%' || text === '+') return this.#current ?? 'none';
    if (text === '-') return this.#previous ?? (bash ? this.#current : undefined) ?? 'none';
    if (/^\d+$/u.test(text)) return this.#jobs.get(Number(text)) ?? 'none';
    const found = this.own().filter(({ command }) =>
      text[0] === '?' ? command.includes(text.slice(1)) : command.startsWith(text),
    );
    return found.length > 1 ? 'ambiguous' : (found[0] ?? 'none');
  }

  /** A line of `jobs`, or a notice. */
  line(job: Job, bash: boolean, withPid = false): string {
    const id = [...this.#jobs].find(([, each]) => each === job)?.[0];
    const mark = job === this.#current ? '+' : job === this.#previous ? '-' : ' ';
    const status = statusOf(job, bash);
    // dash without job control keeps no text of its jobs.
    if (!bash) return `${`[${id}] ${mark} ${withPid ? `${job.pid} ` : ''}${status}`.padEnd(33)}\n`;
    const pid = withPid ? `${job.pid} ` : ' ';
    return `[${id}]${mark} ${pid}${status.padEnd(27)}${job.command}${job.exit ? '' : ' &'}\n`;
  }
}

function statusOf({ exit }: Job, bash: boolean): string {
  if (!exit) return 'Running';
  if (exit.signal !== null) return describe(exit.signal);
  const code = shellCommandExitCode(exit);
  return code === 0 ? 'Done' : bash ? `Exit ${code}` : `Done(${code})`;
}
