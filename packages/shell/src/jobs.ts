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
import { runsProgram } from './command-names.ts';
import type { Word } from './script-tree.ts';

export interface Job {
  readonly pid: number;
  readonly command: string;
  /** Resolves once {@link exit} is set. */
  readonly done: Promise<void>;
  exit?: ProcessExit;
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

/** The program a job of one simple command is; none: it is a shell itself. */
export function programOf([first]: readonly Word[], functions: ReadonlyMap<string, unknown>) {
  const word = /^[\w./@+-]+/u.exec(first?.raw ?? '')?.[0];
  return word !== undefined && !functions.has(word) && runsProgram([word]) ? word : undefined;
}

export class Jobs {
  /** By number. */
  readonly #jobs = new Map<number, Job>();
  /** The statuses `wait` still knows by pid once a job is off the list. */
  readonly #told = new Map<number, ProcessExit>();
  #current: Job | undefined;
  #previous: Job | undefined;
  /** Waited for: {@link forked} takes them off the list. */
  readonly waited = new Set<Job>();
  /** Running when this shell was forked: another shell's children, not to be waited for. */
  readonly foreign = new Set<Job>();
  /** `$!`. */
  last: number | undefined;

  /** What a fork of the shell has. */
  copy(): Jobs {
    const own = new Jobs();
    for (const [id, job] of this.#jobs) {
      own.#jobs.set(id, job);
      if (!job.exit) own.foreign.add(job);
    }
    for (const [pid, exit] of this.#told) own.#told.set(pid, exit);
    for (const job of this.waited) own.waited.add(job);
    own.#current = this.#current;
    own.#previous = this.#previous;
    own.last = this.last;
    return own;
  }

  /** A `( )`, a pipeline's stage, a job, every subshell of dash: `$!` alone stays. */
  clear(): void {
    this.#jobs.clear();
    this.#told.clear();
    this.#current = undefined;
    this.#previous = undefined;
  }

  /** The statuses of jobs off the list. */
  forget(): void {
    this.#told.clear();
  }

  /** Its number: bash's after the last, dash's the first free. */
  add(job: Job, bash: boolean): number {
    this.forked(bash);
    const id = bash ? Math.max(0, ...this.#jobs.keys()) + 1 : this.#free();
    this.#previous = this.list()
      .filter((old) => !old.exit)
      .at(-1);
    this.#jobs.set(id, job);
    this.#current = job;
    this.last = job.pid;
    return id;
  }

  /**
   * The shell starts a process. bash takes the jobs waited for off its list; dash needs a place on
   * it, and with none free forgets the first of them.
   */
  forked(bash: boolean): void {
    if (bash) {
      for (const job of this.list()) if (this.waited.has(job)) this.drop(job);
    } else if (this.#free() > this.#jobs.size) {
      const waited = [...this.#jobs]
        .filter(([, job]) => this.waited.has(job))
        .sort(([a], [b]) => a - b)[0];
      if (waited) this.drop(waited[1], true);
    }
  }

  #free(): number {
    let id = 1;
    while (this.#jobs.has(id)) id++;
    return id;
  }

  /** The current job and the previous one: dash's are the newest, ended or not. */
  #marks(bash: boolean): readonly (Job | undefined)[] {
    return bash ? [this.#current, this.#previous] : this.list().slice(-2).reverse();
  }

  list(): readonly Job[] {
    return [...this.#jobs.values()];
  }

  /** It is off the list; `wait <pid>` still answers unless `forgotten`. */
  drop(job: Job, forgotten = false): void {
    if (job.exit && !forgotten) this.#told.set(job.pid, job.exit);
    this.waited.delete(job);
    for (const [id, each] of this.#jobs) if (each === job) this.#jobs.delete(id);
    if (job !== this.#current && job !== this.#previous) return;
    const running = this.list().filter((each) => !each.exit);
    if (job === this.#current) this.#current = this.#previous;
    if (this.#current?.exit) this.#current = undefined;
    this.#current ??= running.at(-1);
    this.#previous = running.filter((each) => each !== this.#current).at(-1);
  }

  exitOf(pid: number): ProcessExit | undefined {
    return this.#told.get(pid);
  }

  byPid(pid: number): Job | undefined {
    return this.list().find((job) => job.pid === pid);
  }

  /** `%n`, `%%`, `%+`, `%-` (bash: `%+` without a previous one); bash's `%name`, `%?text`. */
  find(spec: string, bash: boolean): Job | 'none' | 'ambiguous' {
    const text = spec.slice(1);
    const [current, previous] = this.#marks(bash);
    if (text === '' || text === '%' || text === '+') return current ?? 'none';
    if (text === '-') return previous ?? (bash ? current : undefined) ?? 'none';
    if (/^\d+$/u.test(text)) return this.#jobs.get(Number(text)) ?? 'none';
    // dash without job control keeps no text of its jobs.
    if (!bash) return 'none';
    const found = this.list().filter(({ command }) =>
      text[0] === '?' ? command.includes(text.slice(1)) : command.startsWith(text),
    );
    return found.length > 1 ? 'ambiguous' : (found[0] ?? 'none');
  }

  /** A line of `jobs`, or a notice. */
  line(job: Job, bash: boolean, withPid = false): string {
    const id = [...this.#jobs].find(([, each]) => each === job)?.[0];
    const mark = '+-'[this.#marks(bash).indexOf(job)] ?? ' ';
    const status = statusOf(job, bash);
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
