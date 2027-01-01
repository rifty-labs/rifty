/** What a shell asks of the machine's process table; a `Shell` on its own is its own machine. */
import type { SignalName } from '@riftydev/io';

/** A row of the table; `command`: its command line. */
export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly command: string;
}

/** kill(2)'s answer. */
export type KillOutcome = 'ok' | 'ESRCH' | 'EPERM';

/** The process a job is, from its `&` to its end. */
export interface JobProcess {
  readonly pid: number;
  /** A sh in this process installed or removed its INT action. */
  listenInt?(listener: (() => void) | undefined): void;
  /** The job is this one command from here on, as after execve. */
  runs(command: string): void;
  /** The job ended by itself. */
  close(): void;
}

export interface ShellProcesses {
  /** Hostless shell: reserve a PID on first observation. The Workbench root is PID 1. */
  rootPid?(): number;
  /**
   * A new process for a job started by `parent` (absent: the terminal's shell); `end` runs when a
   * signal ended it.
   */
  start(command: string, parent: number | undefined, end: (signal: SignalName) => void): JobProcess;
  /** kill(2); `null` is signal 0. */
  signal(pid: number, signal: SignalName | null): KillOutcome;
  /** Every process, in the order they started. */
  list(): readonly ProcessRow[];
}

/** The process a command runs in. */
export interface CommandProcess {
  readonly pid: number;
  /** The command is all of it: the program it starts becomes this process, as after execve. */
  readonly replace: boolean;
}

/** A shell with no host's table: its jobs are all the processes there are; `self`: its own pid, none of theirs. */
export function ownProcesses(self?: number): ShellProcesses {
  const running = new Map<
    number,
    {
      command: string;
      parent: number | undefined;
      int: (() => void) | undefined;
      end(signal: SignalName): void;
    }
  >();
  let last = 1;
  const next = (): number => (++last === self ? ++last : last);
  let root: number | undefined;
  const rootPid = () => {
    root ??= next();
    return root;
  };
  return {
    rootPid,
    start(command, parent, end) {
      const pid = next();
      const job = { command, parent, end, int: undefined as (() => void) | undefined };
      running.set(pid, job);
      return {
        pid,
        listenInt: (listener) => {
          job.int = listener;
        },
        runs: (line) => {
          job.command = line;
        },
        close: () => running.delete(pid),
      };
    },
    signal(pid, signal) {
      const job = running.get(pid);
      if (job === undefined) return pid === 1 ? 'EPERM' : 'ESRCH';
      if (signal === 'SIGINT' && job.int) job.int();
      else if (signal !== null && !IGNORED.has(signal)) {
        running.delete(pid);
        job.end(signal);
      }
      return 'ok';
    },
    list: () =>
      [...running].map(([pid, { command, parent }]) => ({
        pid,
        ppid: parent ?? rootPid(),
        command,
      })),
  };
}

/** Linux's default action for these is none. */
export const IGNORED: ReadonlySet<SignalName> = new Set<SignalName>([
  'SIGCHLD',
  'SIGURG',
  'SIGWINCH',
  'SIGCONT',
]);
