export type ProcessExitSignal = 'SIGINT' | 'SIGTERM';

/** Exact Node-style process exit: code and signal are mutually exclusive. */
export type ProcessExit =
  | { readonly code: number; readonly signal: null }
  | { readonly code: null; readonly signal: ProcessExitSignal };

const SIGNAL_STATUS: Readonly<Record<ProcessExitSignal, number>> = { SIGINT: 130, SIGTERM: 143 };

function isExitNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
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
  if (result.code === null && (result.signal === 'SIGINT' || result.signal === 'SIGTERM'))
    return SIGNAL_STATUS[result.signal];
  throw new TypeError('process exit must contain exactly one supported code or signal');
}
