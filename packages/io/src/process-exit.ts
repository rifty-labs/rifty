import { SIGNALS, type SignalName, isSignalName } from './signals.ts';

export type ProcessExitSignal = SignalName;

/** Exact Node-style process exit: code and signal are mutually exclusive. */
export type ProcessExit =
  | { readonly code: number; readonly signal: null }
  | { readonly code: null; readonly signal: ProcessExitSignal };

function isExitNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Linux's name of the process with this command line (`/proc/<pid>/comm`): `ps` prints it and
 * `pgrep` matches it. Node 24 names its main thread; npm's title is its whole line.
 */
export function processName(command: string): string {
  const [program = ''] = command.split(' ', 1);
  const file = program.slice(program.lastIndexOf('/') + 1);
  return (file === 'node' ? 'MainThread' : file === 'npm' ? command : file).slice(0, 15);
}

/**
 * Numeric shell status for a builtin status or exact supported process exit.
 * Here, not in the shell: npm reads a script's status without loading a shell.
 */
export function shellCommandExitCode(result: number | ProcessExit): number {
  if (typeof result !== 'object' || result === null) {
    if (isExitNumber(result)) return result;
    throw new TypeError(
      `shell command status must be a non-negative safe integer; received ${result}`,
    );
  }
  if (isExitNumber(result.code) && result.signal === null) return result.code;
  if (result.code === null && isSignalName(result.signal)) return 128 + SIGNALS[result.signal];
  throw new TypeError('process exit must contain exactly one supported code or signal');
}
