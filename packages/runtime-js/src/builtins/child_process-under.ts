import { type ChildProcess, releaseOwnerLoop } from './child_process-child.ts';
import type { ChildCommandExit, ChildCommandStdio } from './child_process-commands.ts';
import type { SpawnOptions } from './child_process-exec-file-args.ts';
import type { ChildTerminal } from './child_process-terminal.ts';
import { withChildParent } from './child_process-worker.ts';
import { ownForwardedStdin } from './process-stdin-inherit.ts';

/** `file <argv>` started by a host program as its own child (`ppid`), on piped stdio. */
export function spawnUnder(
  ppid: number,
  file: string,
  argv: readonly string[],
  stdio: ChildCommandStdio,
  terminal: ChildTerminal | undefined,
  spawn: (file: string, argv: string[], options: SpawnOptions) => ChildProcess,
): Promise<ChildCommandExit> {
  // Its stdio is the program's: on the terminal when the program's is (ADR-0619).
  const child = withChildParent(
    ppid,
    () => spawn(file, [...argv], { cwd: stdio.cwd, env: { ...stdio.env }, stdio: 'pipe' }),
    terminal,
  );
  releaseOwnerLoop(child);
  return new Promise((resolve) => {
    let inputStopped = false;
    const stopInput = (): void => {
      inputStopped = true;
    };
    // This pipe belongs to the shell, distinct from the launcher’s public stdin.
    const input = ownForwardedStdin(child.stdin, stopInput);
    child.once('exit', stopInput);
    const kill = (): void => {
      child.kill('SIGTERM');
    };
    stdio.signal?.addEventListener('abort', kill, { once: true });
    if (stdio.signal?.aborted === true) kill();
    child.stdout.on('data', (chunk) => stdio.stdout.write(chunk as Uint8Array));
    child.stderr.on('data', (chunk) => stdio.stderr.write(chunk as Uint8Array));
    void (async () => {
      const reader = stdio.stdin;
      while (reader && !inputStopped) {
        const chunk = await reader.read();
        if (inputStopped || chunk === null) break;
        input.write(chunk);
      }
      if (!inputStopped) input.end();
    })();
    let failed = false;
    child.once('error', (error) => {
      failed = true;
      stdio.stderr.write(`${file}: ${(error as Error).message}\n`);
    });
    child.once('close', (...[code, signal]: unknown[]) => {
      stopInput();
      stdio.signal?.removeEventListener('abort', kill);
      resolve(
        typeof signal === 'string'
          ? { code: null, signal }
          : // A child that never started is the shell's 127.
            { code: failed ? 127 : typeof code === 'number' ? code : 1, signal: null },
      );
    });
  });
}
