/**
 * Real Node's side of a Workbench terminal line: the line through `/bin/sh` behind three
 * pseudo-terminals (pty.py: stdout and stderr apart), the login `env` plus a terminal
 * session's (PTY_SESSION_ENV, ADR-0624); `input` typed, then EOF. `\r\n` (the tty's output
 * mode) as `\n`.
 */
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PTY_SESSION_ENV } from '../browser-unit/fixtures/pty-session-env.ts';

export interface TerminalLineOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly input?: string;
  readonly timeout?: number;
}

export interface TerminalLineRun {
  /** `null`: ended by a signal. */
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const PTY = fileURLToPath(new URL('./pty.py', import.meta.url));

/** `argv` as one sh line, each word single-quoted. */
export function shellLine(argv: readonly string[]): string {
  return argv.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(' ');
}

function invocation(line: string, options: TerminalLineOptions) {
  const env = Object.fromEntries(
    Object.entries({ ...options.env, ...PTY_SESSION_ENV }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const args = ['-I', PTY, line, JSON.stringify(env)];
  if (options.input !== undefined) args.push(options.input);
  return {
    args,
    options: {
      cwd: options.cwd,
      env,
      timeout: options.timeout ?? 60_000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8' as const,
    },
  };
}

function parse(json: string): TerminalLineRun {
  const { code, stdout, stderr } = JSON.parse(json) as {
    code: number;
    stdout: string;
    stderr: string;
  };
  const text = (s: string) => s.replaceAll('\r\n', '\n');
  return { status: code < 0 ? null : code, stdout: text(stdout), stderr: text(stderr) };
}

export function terminalLineSync(line: string, options: TerminalLineOptions): TerminalLineRun {
  const { args, options: run } = invocation(line, options);
  return parse(execFileSync('/usr/bin/python3', args, run));
}

export async function terminalLine(
  line: string,
  options: TerminalLineOptions,
): Promise<TerminalLineRun> {
  const { args, options: run } = invocation(line, options);
  return parse((await promisify(execFile)('/usr/bin/python3', args, run)).stdout);
}
