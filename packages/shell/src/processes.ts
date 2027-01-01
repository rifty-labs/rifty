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
  /**
   * The process of the machine's a command is while it waits for a program (git over its hook), under
   * `parent`, the program under it: `end` tells of each signal it got. Absent, or no answer (`parent` is dead): it is none.
   */
  command?(
    line: string,
    parent: number,
    end: (signal: SignalName) => void,
  ): Pick<JobProcess, 'pid' | 'close'> | undefined;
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
  /** The machine's process it runs in, where its own is the shell's alone (a bash of this realm). */
  readonly machine?: number;
  /** Under a command that waits for it (git's hook): what it starts is that machine's process's, in no one's place. */
  readonly waited?: true;
}

/** A command's `process`: `pid`'s, in the machine's process `machine` where that is another. */
export const commandProcess = (
  pid: number | undefined,
  replace: boolean,
  { machine, waited }: Pick<CommandProcess, 'machine' | 'waited'>,
) =>
  pid === undefined
    ? {}
    : {
        process: {
          pid,
          replace,
          ...(machine !== undefined && { machine }),
          ...(waited && { waited }),
        },
      };

/** The machine's process a command's programs go under. */
export const machineOf = (process: CommandProcess): number => process.machine ?? process.pid;

/** Past any pid of a machine's table, which counts up from 2 or the clock (`firstPidAt`: these in 2032). */
export const BESIDE_MACHINE = 2 ** 31 - 2 ** 20;

/** A shell with no host's table: its jobs are all the processes there are, counted from past `after`. */
export function ownProcesses(after = 1): ShellProcesses {
  const running = new Map<
    number,
    {
      command: string;
      parent: number | undefined;
      int: (() => void) | undefined;
      end(signal: SignalName): void;
    }
  >();
  let last = after;
  let root: number | undefined;
  const rootPid = () => {
    root ??= ++last;
    return root;
  };
  return {
    rootPid,
    start(command, parent, end) {
      const pid = ++last;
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
