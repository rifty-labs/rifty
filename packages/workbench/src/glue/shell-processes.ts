/** The project's process table as its shells use it: a job is a process of it, `kill` is kill(2). */
import type { SignalName } from '@riftydev/io';
import {
  type ProcessHandle,
  type SpawnOptions,
  globalProcessManager,
  readRootProcessSnapshot,
} from '@riftydev/kernel';
import { isIgnoredByDefault, setProcessTitle } from '@riftydev/kernel/internal';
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

/** `line`: the script's `sh` got the signal too. */
export type NpmSignalListener = (signal: SignalName, line: boolean) => void;

/** `null`: it has caught its signal. */
const npmListeners = new Map<number, NpmSignalListener | null>();

/** `process.once` of every signal, for the npm that is `npm`: a second one ends it. */
export function onNpmSignal(npm: CommandProcess, listener: NpmSignalListener): () => void {
  // In a job that is more than npm, as `npm run`, the signal is the job's; an npm in a script's
  // line has the pid of the npm that runs the script: it is that one's.
  if (!npm.replace || npmListeners.has(npm.pid)) return () => {};
  npmListeners.set(npm.pid, listener);
  return () => void npmListeners.delete(npm.pid);
}

function catchOnce(pid: number): NpmSignalListener | null | undefined {
  const listener = npmListeners.get(pid);
  if (listener) npmListeners.set(pid, null);
  return listener;
}

/** A program's npm `pid` alone got `signal`: whether it catches it. */
export function signalNpm(pid: number, signal: SignalName): boolean {
  const listener = catchOnce(pid);
  listener?.(signal, false);
  return Boolean(listener);
}

const mayHoldKey = (word: string): boolean =>
  /:_|_auth|_password/i.test(word) || word.indexOf('@', word.indexOf('://') + 1 || word.length) > 0;

/**
 * npm names its process by the words that are no options: they may hold a key. A value given as the
 * next word stays here; npm has the table that tells it from an operand. A longer line with an npm
 * in it, which `ps` has as its shell's, ends before the first word that may hold one.
 */
export function npmTitle(command: string): string {
  const npm = /^(?:npm|node \S*\/np([mx])-cli\.js)(?= |$)/.exec(command);
  if (npm === null) {
    if (!/\bnp[mx]\b/.test(command)) return command;
    const words = command.split(/(?<=\s)/);
    const key = words.findIndex(mayHoldKey);
    return key < 0 ? command : `${words.slice(0, key).join('')}***`;
  }
  const words = command.slice(npm[0].length + 1).split(' ');
  const key = words.findIndex((word) => /:_|_auth|_password/i.test(word) && !/^-.*=/.test(word));
  const shown = words
    .slice(0, key < 0 ? undefined : key)
    .filter((word) => word !== '' && !word.startsWith('-'))
    .map((word) =>
      word
        .replace(/:\/\/([^/:@]*:)(?:[^/]*|(?!\d+\/).*)@/, '://$1***@')
        .replace(/:\/\/[^/:]*@/, '://***@')
        .replace(/(npms?_)\w{36,}/gi, '$1***'),
    );
  return ['npm', ...(npm[1] === 'x' ? ['exec'] : []), ...shown].join(' ');
}
setProcessTitle(npmTitle);

/** What any realm of the project sees of the table. */
export const processTable: Pick<ShellProcesses, 'list' | 'signal'> = {
  list: readRootProcessSnapshot,
  signal: (pid, signal) => globalProcessManager.signal(pid, signal),
};

export const shellProcesses: ShellProcesses = {
  ...processTable,
  start(command, parent, end) {
    let interrupt: (() => void) | undefined;
    let settle = (): void => {};
    const handle = globalProcessManager.spawn(
      command,
      (io) => {
        settle = () => io.complete?.(0);
        // Its programs get the signal, as npm passes it on and as a terminal's job gets it whole;
        // the job ends of it once they have.
        io.onSignal?.((signal) => {
          if (signal === 'SIGINT' && interrupt) {
            interrupt();
            return true;
          }
          const programs = childrenOf(handle.pid);
          const ends = !isIgnoredByDefault(signal);
          const npm = ends ? catchOnce(handle.pid) : undefined;
          // Its second: it does not wait for the scripts, they end with it.
          if (npm === null) return false;
          if (programs.length === 0) {
            if (npm) npm(signal, true);
            else if (NODE_IGNORES.has(signal)) handle.kill(signal);
            else return false;
            return true;
          }
          if (ends) afterAll(programs, () => (npm ? npm(signal, true) : handle.kill(signal)));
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
      listenInt: (listener) => {
        interrupt = listener;
      },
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
