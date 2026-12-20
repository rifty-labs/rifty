import { shellCommandExitCode } from '@riftydev/io';
import type { ProcessExit } from '@riftydev/shell';
import type { OwnerToPageFrame } from './pty-protocol.ts';

/** Both shell status and physical final-command provenance carried by pty:exit. */
export interface PtyRunResult {
  readonly exitCode: number;
  readonly exit: ProcessExit;
}

/** `pty:exit.error`: the line failed; a terminal's run still drains to the next prompt (bash). */
export class PtyRunError extends Error {}

export function ptyRunResult(frame: Extract<OwnerToPageFrame, { type: 'pty:exit' }>): PtyRunResult {
  if (frame.error !== undefined) throw new PtyRunError(frame.error);
  if (!Number.isSafeInteger(frame.code) || frame.code < 0) {
    throw new TypeError(
      `pty:exit shell status must be a non-negative safe integer; received ${frame.code}`,
    );
  }
  // Validate physical exit without deriving independent shell status (ADR-0257).
  shellCommandExitCode(frame.exit);
  return { exitCode: frame.code, exit: frame.exit };
}
