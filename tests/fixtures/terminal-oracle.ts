/**
 * Real Node's side of a Workbench terminal line (`terminal.run(line)`): the line through
 * `/bin/sh` with stdout and stderr on pseudo-terminals, stdin a pipe (ADR-0619; pty.py), the
 * login `env` plus a terminal session's (PTY_SESSION_ENV, ADR-0624); `input` written to stdin,
 * then EOF. A timeout kills the line's process group.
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

// The line's env and input reach pty.py on its stdin, never in its argv (an error prints argv).
function invocation(line: string, options: TerminalLineOptions) {
  const env = Object.fromEntries(
    Object.entries({ ...options.env, ...PTY_SESSION_ENV }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const config = JSON.stringify({
    line,
    env,
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  return {
    config,
    run: {
      cwd: options.cwd,
      env,
      timeout: options.timeout ?? 60_000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8' as const,
    },
  };
}

function parse(json: string, text: (s: string) => string): TerminalLineRun {
  const { code, stdout, stderr } = JSON.parse(json) as {
    code: number;
    stdout: string;
    stderr: string;
  };
  return { status: code < 0 ? null : code, stdout: text(stdout), stderr: text(stderr) };
}

/** The tty's output mode (`\r\n`) as `\n`. */
const lf = (s: string) => s.replaceAll('\r\n', '\n');

export function terminalLineSync(line: string, options: TerminalLineOptions): TerminalLineRun {
  const { config, run } = invocation(line, options);
  return parse(execFileSync('/usr/bin/python3', ['-I', PTY], { ...run, input: config }), lf);
}

/** The terminal's bytes as written (`\r\n` kept), for a caller that renders them. */
export async function terminalLineRaw(
  line: string,
  options: TerminalLineOptions,
): Promise<TerminalLineRun> {
  const { config, run } = invocation(line, options);
  const pending = promisify(execFile)('/usr/bin/python3', ['-I', PTY], run);
  pending.child.stdin?.end(config);
  return parse((await pending).stdout, (s) => s);
}

export async function terminalLine(
  line: string,
  options: TerminalLineOptions,
): Promise<TerminalLineRun> {
  const { stdout, stderr, status } = await terminalLineRaw(line, options);
  return { status, stdout: lf(stdout), stderr: lf(stderr) };
}
