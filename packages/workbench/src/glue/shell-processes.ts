/** The project's process table as its shells use it: a job is a process of it, `kill` is kill(2). */
import type { SignalName } from '@riftydev/io';
import { type SpawnOptions, globalProcessManager, readRootProcessSnapshot } from '@riftydev/kernel';
import { isIgnoredByDefault } from '@riftydev/kernel/internal';
import type { CommandProcess, ShellProcesses } from '@riftydev/shell';

/** What any realm of the project sees of the table. */
export const processTable: Pick<ShellProcesses, 'list' | 'signal'> = {
  list: readRootProcessSnapshot,
  signal: (pid, signal) => globalProcessManager.signal(pid, signal),
};

export const shellProcesses: ShellProcesses = {
  ...processTable,
  start(command, parent, end) {
    let settle = (): void => {};
    let stopping: SignalName | undefined;
    const handle = globalProcessManager.spawn(
      command,
      (io) => {
        settle = () => io.complete?.(0);
        // Its programs get the signal, as npm passes it on and as a terminal's job gets it whole;
        // the job ends of it once they have.
        io.onSignal?.((signal) => {
          if (isIgnoredByDefault(signal)) return true;
          const children = globalProcessManager.list().filter(({ ppid }) => ppid === handle.pid);
          if (children.length === 0) return false;
          let left = children.length;
          const first = stopping === undefined;
          stopping ??= signal;
          for (const child of children) {
            if (first)
              child.on('exit', () => {
                if (--left === 0) handle.kill(stopping);
              });
            globalProcessManager.signal(child.pid, signal);
          }
          return true;
        });
        return new Promise<void>((resolve) => io.signal.addEventListener('abort', () => resolve()));
      },
      parent,
    );
    handle.on('exit', (_code, signal) => {
      if (signal !== null) end(signal as SignalName);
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
