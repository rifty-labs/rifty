/**
 * A sh file's process (ADR-0618): the script runs in this Worker before any
 * Node program. A top-level `exec` of node makes this same process (PID, ppid,
 * stdio, kernel handle) that program, as Linux `execve`; `exec` of another sh
 * file runs it in the same process.
 */
import { NotImplementedError } from '@riftydev/io';
import { classifyNodeInvocation, lookupChildCommand } from '@riftydev/runtime-js';
import { createChildProcessBuiltin, spawnUnder } from '@riftydev/runtime-js/builtins/child_process';
import { runShFile } from '@riftydev/shell/child-commands';
import { joinPath, normalizePath } from '@riftydev/vfs';

type NodeProcess = typeof globalThis.process;

export type ShProcessEnd =
  | { readonly kind: 'exit'; readonly code: number }
  /** Continue this Worker as `node <entry> <args>`. */
  | { readonly kind: 'node'; readonly entry: string; readonly args: readonly string[] };

export async function runShProcess(proc: NodeProcess, zero: string): Promise<ShProcessEnd> {
  const { spawn } = createChildProcessBuiltin();
  const input = lazyStdin(proc);
  let [name, args]: [string, readonly string[]] = [zero, proc.argv.slice(2)];
  for (;;) {
    const end = await runShFile(name, args, {
      cwd: proc.cwd(),
      env: proc.env as Record<string, string>,
      stdin: input.reader,
      stdout: { write: (chunk) => void proc.stdout.write(chunk) },
      stderr: { write: (chunk) => void proc.stderr.write(chunk) },
      programs: ['node', 'ps', 'kill'],
      spawn: (file, argv, stdio) => spawnUnder(proc.pid, file, argv, stdio, spawn),
    });
    if (end.kind === 'exit') return end;
    proc.env = { ...end.env };
    if (end.cwd !== proc.cwd()) proc.chdir(end.cwd);
    const found = lookupChildCommand(end.file, end.argv, { cwd: end.cwd, env: end.env });
    // Another sh file: this process stays a shell, its stdin reader goes on.
    if (found.kind === 'sh') {
      [name, args] = [found.argv[0]!, found.argv.slice(1)];
      continue;
    }
    const argv =
      found.kind === 'node'
        ? found.argv
        : found.kind === 'machine' && found.name === 'node'
          ? end.argv
          : undefined;
    const invocation = argv && classifyNodeInvocation(argv);
    const line = `exec ${end.file} ${end.argv.join(' ')}`;
    if (
      invocation?.kind === 'badOption' ||
      (invocation?.kind === 'entry' && invocation.execArgv !== undefined)
    )
      throw new NotImplementedError(
        'child_process.sh.exec-node-option',
        `${line}: node options at exec`,
      );
    if (invocation?.kind !== 'entry')
      throw new NotImplementedError(
        'child_process.sh.exec',
        `${line}: becomes 'node <file>' or a sh file only`,
      );
    const entry = normalizePath(
      invocation.arg.startsWith('/') ? invocation.arg : joinPath(end.cwd, invocation.arg),
    );
    input.release();
    return { kind: 'node', entry, args: invocation.scriptArgs };
  }
}

/**
 * The process's stdin, read only once a command reads it. The script's commands
 * get it through rifty pipes, not a shared descriptor: bytes one took (or the
 * end it saw) cannot return to what `exec` starts, so that `exec` refuses.
 */
function lazyStdin(proc: NodeProcess) {
  const chunks: Uint8Array[] = [];
  let state: 'idle' | 'reading' | 'ended' = 'idle';
  let taken = false;
  let wake: (() => void) | undefined;
  const onData = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    wake?.();
  };
  const onEnd = (): void => {
    state = 'ended';
    wake?.();
  };
  return {
    reader: {
      async read(): Promise<Uint8Array | null> {
        if (state === 'idle') {
          state = 'reading';
          proc.stdin.on('data', onData).on('end', onEnd);
        }
        for (;;) {
          const chunk = chunks.shift();
          if (chunk !== undefined) {
            taken = true;
            return chunk;
          }
          if (state === 'ended') return null;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
    },
    /** Hand stdin, untouched, to the program `exec` starts. */
    release(): void {
      if (state === 'idle') return;
      proc.stdin.off('data', onData).off('end', onEnd);
      if (taken || state === 'ended' || chunks.length > 0)
        throw new NotImplementedError(
          'child_process.sh.exec-after-stdin-read',
          "a command of the script read the process's stdin before exec",
        );
      proc.stdin.pause();
    },
  };
}
