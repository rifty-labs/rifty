import type { SignalName } from '@riftydev/io';
import type { InstallScriptExit } from '@riftydev/npm-client';
import {
  type CommandContext,
  type CommandProcess,
  type ForegroundSignals,
  type ProcessExit,
  SHELL_IGNORES,
  type Shell,
  runForegroundSh,
} from '@riftydev/shell';
import { ForegroundPrograms } from './foreground-programs.ts';

/** Execute one npm lifecycle body in its real nested Shell and preserve exact exit. */
export async function runNestedShellCommand(
  shell: Shell,
  command: string,
  ctx: CommandContext,
): Promise<ProcessExit> {
  try {
    return await runForegroundSh(ctx, async (scope) => {
      const result = await shell.run(command, {
        onChunk: (chunk, stream) => {
          if (stream === 'stdout') ctx.stdout.write(chunk);
          else ctx.stderr.write(chunk);
        },
        ...scope,
      });
      return result.exit;
    });
  } finally {
    await shell.dispose();
  }
}

/**
 * A package's script: its output kept, its input at its end. A key ends it, not npm, which is one of
 * the foreground's programs until then and lets the line go on.
 */
export async function runCapturedShellCommand(
  shell: Shell,
  command: string,
  at: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
    readonly foreground?: ForegroundSignals;
    readonly process?: CommandProcess;
  },
  /** A throw that is the script's own end, not the host's: npm gets exit 1 and its output. */
  scriptFailed?: (error: unknown) => boolean,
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
  const line = new AbortController();
  const programs = new ForegroundPrograms(() => line.abort());
  const stop = () => line.abort(at.signal?.reason);
  if (at.signal?.aborted) stop();
  else at.signal?.addEventListener('abort', stop, { once: true });
  let key: SignalName | undefined;
  const leave = at.foreground?.join((sent) => {
    if (!SHELL_IGNORES.has(sent)) key ??= sent;
    programs.send(sent);
  });
  try {
    const exit = await runNestedShellCommand(shell, command, {
      cwd: at.cwd,
      env: { ...at.env },
      stdout: keep('stdout'),
      stderr: keep('stderr'),
      // npm's child writes to it over a socket pair.
      outputs: [0o140777, 0o140777],
      stdin: { read: async () => null },
      signal: line.signal,
      foreground: {
        get ending() {
          return at.foreground?.ending ?? programs.ending;
        },
        join: (deliver) => programs.join(deliver),
      },
      ...(at.process === undefined ? {} : { process: at.process }),
    }).catch((error: unknown) => {
      if (scriptFailed?.(error)) return { code: 1, signal: null };
      throw error;
    });
    return { ...(key === undefined ? exit : { code: null, signal: key }), ...output };
  } finally {
    at.signal?.removeEventListener('abort', stop);
    leave?.(null);
  }
}
