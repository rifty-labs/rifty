/** The project's process table as its shells use it: a job is a process of it, `kill` is kill(2). */
import type { SignalName } from '@riftydev/io';
import { type ProcessHandle, type SpawnOptions, globalProcessManager } from '@riftydev/kernel';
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
function afterAll(programs: readonly ProcessHandle[], then: () => unknown): void {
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

/** `line`: the script's `sh` got the signal too, or it runs a command of its own (`sleep`). */
export type NpmSignalListener = (signal: SignalName, line: boolean) => void;

const npmListeners = new Map<number, NpmSignalListener>();
/** Those of the terminal's `&`. */
const jobs = new Set<number>();

/** `process.once` of every signal, for the npm that is `npm`: a second one ends it. */
export function onNpmSignal(npm: CommandProcess, listener: NpmSignalListener): () => void {
  // Below a job that is not npm, as in `npm run`, the signal is the job's.
  if (!npm.replace && jobs.has(npm.pid)) return () => {};
  npmListeners.set(npm.pid, listener);
  return () => void npmListeners.delete(npm.pid);
}

/** Whether the npm `pid` catches it. */
export function signalNpm(
  pid: number,
  signal: SignalName,
  line = childrenOf(pid).length === 0,
): boolean {
  const listener = npmListeners.get(pid);
  npmListeners.delete(pid);
  listener?.(signal, line);
  return listener !== undefined;
}

export const shellProcesses: ShellProcesses = {
  signal: (pid, signal) => globalProcessManager.signal(pid, signal),
  start(command, parent, end) {
    let settle = (): void => {};
    const handle = globalProcessManager.spawn(
      command,
      (io) => {
        settle = () => io.complete?.(0);
        // Its programs get the signal, as npm passes it on and as a terminal's job gets it whole;
        // the job ends of it once they have.
        io.onSignal?.((signal) => {
          const programs = childrenOf(handle.pid);
          if (programs.length === 0) {
            if (!isIgnoredByDefault(signal) && signalNpm(handle.pid, signal, true)) return true;
            if (!NODE_IGNORES.has(signal)) return false;
            handle.kill(signal);
            return true;
          }
          if (!isIgnoredByDefault(signal))
            afterAll(programs, () => signalNpm(handle.pid, signal, true) || handle.kill(signal));
          for (const { pid } of programs) globalProcessManager.signal(pid, signal);
          return true;
        });
        return new Promise<void>((resolve) => io.signal.addEventListener('abort', () => resolve()));
      },
      parent,
    );
    jobs.add(handle.pid);
    handle.on('exit', () => jobs.delete(handle.pid));
    // SIGKILL cuts its programs with it: a Worker's end comes later, and the shell waits for it.
    handle.on('exit', (_code, signal) => {
      if (signal !== null) afterAll(childrenOf(handle.pid), () => end(signal as SignalName));
    });
    return { pid: handle.pid, close: () => settle() };
  },
};

/** Where a command's program goes in the table: `spawnWorker`'s last arguments. */
export function processPlace(process: CommandProcess | undefined): [number, SpawnOptions] {
  return [process?.pid ?? 1, process?.replace ? { replace: true } : {}];
}
