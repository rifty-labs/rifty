/** The project's process table as its shells use it: a job is a process of it, `kill` is kill(2). */
import type { SignalName } from '@riftydev/io';
import {
  type ProcessHandle,
  type SpawnOptions,
  globalProcessManager,
  readRootProcessSnapshot,
} from '@riftydev/kernel';
import { isIgnoredByDefault } from '@riftydev/kernel/internal';
import type { CommandProcess, ShellProcesses } from '@riftydev/shell';

/** A Node program ignores them; the shell itself and its own commands (`sleep`) die of them. */
const NODE_IGNORES: ReadonlySet<SignalName> = new Set<SignalName>([
  'SIGPIPE',
  'SIGUSR1',
  'SIGXFSZ',
]);

const childrenOf = (pid: number): ProcessHandle[] =>
  globalProcessManager
    .list()
    .filter(({ ppid, exitCode, signalCode }) => ppid === pid && (exitCode ?? signalCode) === null);

/** `then` runs with the end of the last of `programs`, before what waits for that one goes on. */
function afterAll(programs: readonly ProcessHandle[], then: () => void): void {
  const left = new Set(programs);
  if (left.size === 0) then();
  for (const program of programs) {
    // `'close'` alone: its realm was lost.
    for (const event of ['exit', 'close'])
      program.on(event, () => {
        if (left.delete(program) && left.size === 0) then();
      });
  }
}

/** What any realm of the project sees of the table. */
export const processTable: Pick<ShellProcesses, 'list' | 'signal'> = {
  list: readRootProcessSnapshot,
  signal: (pid, signal) => globalProcessManager.signal(pid, signal),
};

export const shellProcesses: ShellProcesses = {
  ...processTable,
  start(command, parent, end) {
    let settle = (): void => {};
    let stopping = false;
    const handle = globalProcessManager.spawn(
      command,
      (io) => {
        settle = () => io.complete?.(0);
        // Its programs get the signal, as npm passes it on and as a terminal's job gets it whole;
        // the job ends of it once they have.
        io.onSignal?.((signal) => {
          const programs = childrenOf(handle.pid);
          if (programs.length === 0) {
            if (!NODE_IGNORES.has(signal)) return false;
            handle.kill(signal);
            return true;
          }
          if (!stopping && !isIgnoredByDefault(signal)) {
            stopping = true;
            afterAll(programs, () => handle.kill(signal));
          }
          for (const { pid } of programs) globalProcessManager.signal(pid, signal);
          return true;
        });
        return new Promise<void>((resolve) => io.signal.addEventListener('abort', () => resolve()));
      },
      parent,
    );
    // SIGKILL cuts its programs with it: a Worker's end comes later, and the shell waits for it.
    handle.on('exit', (_code, signal) => {
      if (signal !== null) afterAll(childrenOf(handle.pid), () => end(signal as SignalName));
    });
    return {
      pid: handle.pid,
      runs: (command) => {
        if (handle.kind === 'same-realm') handle.command = command;
      },
      close: () => settle(),
    };
  },
};

/** Where a command's program goes in the table: `spawnWorker`'s last arguments. */
export function processPlace(process: CommandProcess | undefined): [number, SpawnOptions] {
  return [process?.pid ?? 1, process?.replace ? { replace: true } : {}];
}
