/**
 * Node v24.16.0 `lib/internal/main/watch_mode.js` (MIT): what a process started with `--watch` runs
 * in place of its program, which is its child. The child names its modules over IPC
 * (`module-reports.ts`); with `--watch-path` it has no channel. `fork` where Node calls `spawn`
 * (TODO(backlog: runtime-js/spawn-ipc-stdio-slot)): the same child.
 */
import type { ChildProcess } from 'node:child_process';
import type { NodeCommandLine } from '../../internal/node-command-line.ts';
import { FilesWatcher } from './files-watcher.ts';

export interface WatchHost {
  readonly childProcess: typeof import('node:child_process');
  readonly fs: typeof import('node:fs');
  readonly path: typeof import('node:path');
  readonly url: typeof import('node:url');
  readonly util: typeof import('node:util');
  readonly signals: Readonly<Record<string, number>>;
  readonly process: NodeJS.Process;
  /** The line's options and `argv` past them, the program as it was typed. */
  readonly values: NodeCommandLine['values'];
  readonly command: readonly string[];
  readonly colorize: boolean;
}

export function runWatchMode(host: WatchHost): void {
  const { childProcess, path, process, values, command, colorize } = host;
  const color = (code: string) => (colorize ? `\u001b${code}` : '');
  const blue = color('[34m');
  const green = color('[32m');
  const red = color('[31m');
  const white = color('[39m');
  const clear = values.get('--watch-preserve-output') === true ? '' : color('c');
  const list = (name: string) => (values.get(name) as readonly string[] | undefined) ?? [];
  const say = (text: string) => process.stdout.write(text);

  const killSignal = validSignal(host, (values.get('--watch-kill-signal') as string) ?? 'SIGTERM');
  const watchedPaths = list('--watch-path').map((given) => path.resolve(given));
  const filter = watchedPaths.length === 0;
  const name = host.util.inspect(command.join(' '));
  const execArgv = withoutWatchOptions(process.execArgv);

  let child: ChildProcess;
  let exited = false;
  let restarting = false;
  let graceTimer: NodeJS.Timeout | undefined;

  const watcher = new FilesWatcher(host, filter, () => void restart());
  for (const watched of watchedPaths) watcher.watchPath(watched);

  function start(): void {
    exited = false;
    const env = { ...process.env, WATCH_REPORT_DEPENDENCIES: '1' };
    child = filter
      ? childProcess.fork(command[0] as string, command.slice(1), {
          execArgv,
          env,
          stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        })
      : childProcess.spawn(process.execPath, [...execArgv, ...command], { env, stdio: 'inherit' });
    watcher.watchChildProcessModules(child);
    for (const file of list('--env-file')) watcher.filterFile(path.resolve(file));
    for (const file of list('--env-file-if-exists')) watcher.filterFile(path.resolve(file), false);
    child.once('exit', (code) => {
      exited = true;
      const ended = code === 0 ? `${blue}Completed` : `${red}Failed`;
      say(`${ended} running ${name}. Waiting for file changes before restarting...${white}\n`);
    });
  }

  async function killAndWait(signal: NodeJS.Signals, force = false): Promise<number | null> {
    child.removeAllListeners();
    if ((child.killed || exited) && !force) return null;
    const exit = new Promise<number | null>((resolve) => child.once('exit', resolve));
    child.kill(signal);
    return exit;
  }

  /** Says so when the process takes more than 500 ms to stop. */
  function reportGracefulTermination(): () => void {
    let reported = false;
    clearTimeout(graceTimer);
    graceTimer = setTimeout(() => {
      reported = true;
      say(`${blue}Waiting for graceful termination...${white}\n`);
    }, 500);
    graceTimer.unref();
    return () => {
      clearTimeout(graceTimer);
      if (reported) say(`${clear}${green}Gracefully restarted ${name}${white}\n`);
    };
  }

  async function restart(): Promise<void> {
    if (restarting) return;
    restarting = true;
    try {
      say(`${clear}${green}Restarting ${name}${white}\n`);
      // The old child may still get messages, it sends none.
      watcher.destroyIPC();
      watcher.clearFileFilters();
      const clearGraceReport = reportGracefulTermination();
      await killAndWait(killSignal);
      clearGraceReport();
      start();
    } finally {
      restarting = false;
    }
  }

  start();
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.on(signal, async () => {
      watcher.clear();
      process.exit((await killAndWait(signal, true)) ?? 0);
    });
}

/** Node's `convertToValidSignal` of a name. */
function validSignal({ signals }: WatchHost, given: string): NodeJS.Signals {
  const name = given.toUpperCase();
  if (Object.hasOwn(signals, name)) return name as NodeJS.Signals;
  throw Object.assign(new TypeError(`Unknown signal: ${given}`), { code: 'ERR_UNKNOWN_SIGNAL' });
}

function withoutWatchOptions(execArgv: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < execArgv.length; index++) {
    const arg = execArgv[index] as string;
    // The program's name is behind it (`classifyNodeInvocation`).
    if (arg === '--') break;
    if (arg === '--watch' || arg.startsWith('--watch=')) continue;
    if (arg.startsWith('--watch-path')) {
      if (arg[12] !== '=') index++;
      continue;
    }
    kept.push(arg);
  }
  return kept;
}
