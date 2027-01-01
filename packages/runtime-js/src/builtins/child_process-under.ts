import { globalProcessManager } from '@riftydev/kernel';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import { type ChildProcess, releaseOwnerLoop } from './child_process-child.ts';
import {
  type ChildCommandExit,
  type ChildCommandStdinReader,
  type ChildCommandStdio,
  parentOf,
} from './child_process-commands.ts';
import type { SpawnOptions } from './child_process-exec-file-args.ts';
import type { ChildTerminal } from './child_process-terminal.ts';
import { nodeWorkerRouteAvailable } from './child_process-worker-route.ts';
import { withChildParent } from './child_process-worker.ts';
import { ownForwardedStdin } from './process-stdin-inherit.ts';

/**
 * `file <argv>` started by a host program (`ppid`) as its own child, or under `stdio.parent` (its
 * command waiting for it): fd 0 the program's own,
 * inherited (read on the child's demand, the rest stays for the program's next command), fds 1/2
 * piped into the program's.
 */
export function spawnUnder(
  ppid: number,
  file: string,
  argv: readonly string[],
  stdio: ChildCommandStdio,
  terminal: ChildTerminal | undefined,
  /** It is a host program too: it reads the parent's stdin itself, in any realm. */
  program: boolean,
  spawn: (file: string, argv: string[], options: SpawnOptions) => ChildProcess,
): Promise<ChildCommandExit> {
  // A same-realm child (no Worker route) has no on-demand inherited read (compat ❌): the program
  // copies its stdin into the child's pipe (declared).
  const copied =
    stdio.stdin && !program && !nodeWorkerRouteAvailable() && !isSandboxToolchainRealm();
  // Its stdio is the program's: on the terminal when the program's is (ADR-0619).
  const parent = parentOf(ppid, stdio);
  let child: ChildProcess;
  try {
    child = withChildParent(
      parent,
      () =>
        spawn(file, [...argv], {
          cwd: stdio.cwd,
          env: { ...stdio.env },
          stdio: [copied ? 'pipe' : stdio.stdin ? 'inherit' : 'ignore', 'pipe', 'pipe'],
        }),
      terminal,
      stdio.stdin,
    );
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'ESRCH') throw error;
    // The program died of a signal whose word is still on its way here: it goes no further.
    return new Promise((resolve) => {
      const end = (): void => resolve({ code: 1, signal: null });
      if (stdio.signal?.aborted === false)
        stdio.signal.addEventListener('abort', end, { once: true });
      else end();
    });
  }
  releaseOwnerLoop(child);
  if (stdio.replaces && child.pid !== undefined) globalProcessManager.replaced(parent, child.pid);
  if (copied) copyStdin(stdio.stdin as ChildCommandStdinReader, child);
  return new Promise((resolve) => {
    const kill = (): void => {
      // The program died of a signal: its child is no part of that. It may have it too, and handle it.
      if (!globalProcessManager.signals.isDying(ppid)) child.kill('SIGTERM');
    };
    stdio.signal?.addEventListener('abort', kill, { once: true });
    if (stdio.signal?.aborted === true) kill();
    const leave = stdio.foreground?.join((signal) => {
      if (child.pid !== undefined) globalProcessManager.signal(child.pid, signal, true);
    });
    child.stdout.on('data', (chunk) => stdio.stdout.write(chunk as Uint8Array));
    child.stderr.on('data', (chunk) => stdio.stderr.write(chunk as Uint8Array));
    let failed = false;
    child.once('error', (error) => {
      failed = true;
      stdio.stderr.write(`${file}: ${(error as Error).message}\n`);
    });
    child.once('close', (...[code, signal]: unknown[]) => {
      stdio.signal?.removeEventListener('abort', kill);
      leave?.(typeof signal === 'string' ? signal : null);
      resolve(
        typeof signal === 'string'
          ? { code: null, signal }
          : // A child that never started is the shell's 127.
            { code: failed ? 127 : typeof code === 'number' ? code : 1, signal: null },
      );
    });
  });
}

/** The program's stdin copied into `child`'s pipe until either ends; the child's end withdraws the read. */
function copyStdin(reader: ChildCommandStdinReader, child: ChildProcess): void {
  const stopping = new AbortController();
  const stop = (): void => stopping.abort();
  const input = ownForwardedStdin(child.stdin, stop);
  child.once('exit', stop);
  child.once('close', stop);
  void (async () => {
    for (;;) {
      const chunk = await reader.read(stopping.signal);
      if (stopping.signal.aborted) return;
      if (chunk === null) return input.end();
      input.write(chunk);
    }
  })();
}
