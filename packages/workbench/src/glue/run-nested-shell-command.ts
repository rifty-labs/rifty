import type { InstallScriptExit } from '@riftydev/npm-client';
import type { CommandContext, CommandProcess, ProcessExit, Shell } from '@riftydev/shell';

/** Execute one npm lifecycle body in its real nested Shell and preserve exact exit. */
export async function runNestedShellCommand(
  shell: Shell,
  command: string,
  ctx: CommandContext,
): Promise<ProcessExit> {
  try {
    const result = await shell.run(command, {
      onChunk: (chunk, stream) => {
        if (stream === 'stdout') ctx.stdout.write(chunk);
        else ctx.stderr.write(chunk);
      },
      signal: ctx.signal,
      isTTY: ctx.isTTY,
      stderrIsTTY: ctx.stderrIsTTY,
      cols: ctx.cols,
      rows: ctx.rows,
      stdin: ctx.stdin,
      ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
      terminal: ctx.terminal,
      ...(ctx.process ? { process: ctx.process.pid } : {}),
      hostRun: ctx.hostRun,
      awaitAbortSettlement: true,
    });
    return result.exit;
  } finally {
    await shell.dispose();
  }
}

/** The same without a terminal: its output kept, its input at its end. */
export async function runCapturedShellCommand(
  shell: Shell,
  command: string,
  at: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
    readonly process?: CommandProcess;
  },
): Promise<InstallScriptExit> {
  const output = { stdout: '', stderr: '' };
  const keep = (stream: 'stdout' | 'stderr'): CommandContext['stdout'] => {
    const decoder = new TextDecoder();
    return {
      write(chunk) {
        output[stream] +=
          typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      },
    };
  };
  const exit = await runNestedShellCommand(shell, command, {
    cwd: at.cwd,
    env: { ...at.env },
    stdout: keep('stdout'),
    stderr: keep('stderr'),
    stdin: { read: async () => null },
    ...(at.signal === undefined ? {} : { signal: at.signal }),
    ...(at.process === undefined ? {} : { process: at.process }),
  });
  return { ...exit, ...output };
}
