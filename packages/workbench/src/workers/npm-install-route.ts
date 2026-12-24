/**
 * `npm install`, `ci` and `uninstall` of a guest's npm process: the owner installs, the process
 * prints and ends as npm does. Calls are short, the wait is the guest's own timer: a call blocks
 * every process between the guest and the owner, and the output has to pass through them.
 */
import type { SyncRpcCallerContext, SyncRpcDispatcher } from '@riftydev/kernel';
import { NPM_INSTALL, NPM_MOUNT } from '../glue/npm-entry.ts';
import { isNpmFailure, isSilent } from '../glue/npm-log.ts';

export interface NpmInstallRequest {
  /** npm's arguments, the command first. */
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export type NpmInstallMessage =
  | ({ readonly op: 'start' } & NpmInstallRequest)
  /** What was written since the last call. */
  | { readonly op: 'next'; readonly id: number }
  /** Stops it; `next` tells when it has put `package.json` back. */
  | { readonly op: 'stop'; readonly id: number }
  /** Stops it for a caller that is gone. */
  | { readonly op: 'drop'; readonly id: number };

/** Runs one in the owner: its exit code, its output as it comes. */
export type NpmProgramInstall = (
  request: NpmInstallRequest,
  write: (fd: 1 | 2, text: string) => void,
  signal: AbortSignal,
) => Promise<number>;

export interface Progress {
  readonly output: readonly (readonly [fd: 1 | 2, text: string])[];
  readonly exit?: number;
}

interface Run {
  output: (readonly [fd: 1 | 2, text: string])[];
  exit?: number;
  readonly stop: AbortController;
}

/** Sends one message to the owner, or to the process on the way to it. */
export type NpmInstallCall = (message: NpmInstallMessage) => unknown;

/** Runs the installs; a caller that is gone, or a closed owner, stops its own. */
export function createNpmInstalls(install: NpmProgramInstall) {
  const runs = new Map<number, Run>();
  // A stopped install still unwinds.
  const working = new Set<Promise<void>>();
  let last = 0;
  const stop = (reason: string) => {
    for (const run of runs.values()) run.stop.abort(new Error(reason));
  };
  return {
    /** The command that started them is stopped. */
    stop: () => stop('npm was stopped'),
    handle(raw: unknown, caller?: SyncRpcCallerContext): { id: number } | Progress | null {
      const call = raw as NpmInstallMessage;
      if (call.op === 'start') {
        const id = ++last;
        const stop = new AbortController();
        const run: Run = { output: [], stop };
        const write = (fd: 1 | 2, text: string) => void run.output.push([fd, text]);
        const work: Promise<void> = install(call, write, stop.signal).then(
          (exit) => {
            run.exit = exit;
          },
          (error) => {
            if (!isSilent(call.env) || !isNpmFailure(error))
              write(2, `npm: ${error instanceof Error ? error.message : String(error)}\n`);
            run.exit = 1;
          },
        );
        working.add(work);
        void work.then(() => working.delete(work));
        runs.set(id, run);
        caller?.detached?.addEventListener('abort', () => this.handle({ op: 'drop', id }));
        return { id };
      }
      const run = runs.get(call.id);
      if (call.op === 'stop' || call.op === 'drop') {
        if (call.op === 'drop') runs.delete(call.id);
        run?.stop.abort(new Error('npm was stopped'));
        return null;
      }
      if (run === undefined) throw new Error('npm: no such install');
      const { exit, output } = run;
      run.output = [];
      if (exit !== undefined) runs.delete(call.id);
      return { output, ...(exit === undefined ? {} : { exit }) };
    },
    async close(): Promise<void> {
      stop('the project is closed');
      runs.clear();
      await Promise.all(working);
    },
  };
}

/** A process between the guest and the owner: its child's end stops the child's install. */
export function relayNpmInstall(send: NpmInstallCall) {
  return (raw: unknown, caller?: SyncRpcCallerContext): unknown => {
    const call = raw as NpmInstallMessage;
    const reply = send(call);
    if (call.op === 'start') {
      const { id } = reply as { id: number };
      caller?.detached?.addEventListener('abort', () => void send({ op: 'drop', id }));
    }
    return reply;
  };
}

/** npm's calls of this realm's children go on to the owner. */
export function relayNpm(
  dispatcher: SyncRpcDispatcher,
  call: (method: string, request: unknown) => unknown,
): void {
  dispatcher.register(NPM_MOUNT, (request) => call(NPM_MOUNT, request));
  dispatcher.register(
    NPM_INSTALL,
    relayNpmInstall((message) => call(NPM_INSTALL, message)),
  );
}

const POLL_MS = 50;

/** The guest's side: the install's exit code, its output on the way. */
export async function installInOwner(
  request: NpmInstallRequest,
  proc: NodeJS.Process,
  send: NpmInstallCall,
): Promise<number> {
  const { id } = send({ op: 'start', ...request }) as { id: number };
  const signals = ['SIGINT', 'SIGTERM'] as const;
  let stoppedBy: NodeJS.Signals | undefined;
  const release = () => {
    for (const name of signals) proc.removeListener(name, stop);
  };
  // A second signal finds no listener: it ends the process at once.
  const stop = (signal: NodeJS.Signals) => {
    stoppedBy = signal;
    release();
    send({ op: 'stop', id });
  };
  for (const name of signals) proc.on(name, stop);
  for (;;) {
    const { output, exit } = send({ op: 'next', id }) as Progress;
    if (stoppedBy === undefined)
      for (const [fd, text] of output) (fd === 1 ? proc.stdout : proc.stderr).write(text);
    if (exit !== undefined) {
      release();
      if (stoppedBy !== undefined) proc.kill(proc.pid, stoppedBy);
      return exit;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
