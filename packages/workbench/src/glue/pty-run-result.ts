import { shellCommandExitCode } from '@riftydev/io';
import type { ProcessExit } from '@riftydev/shell';
import type { OwnerToPageFrame } from './pty-protocol.ts';

/** Both shell status and physical final-command provenance carried by pty:exit. */
export interface PtyRunResult {
  readonly exitCode: number;
  readonly exit: ProcessExit;
  /** stdinIsTTY: input no program read — the owner's, then writes it never took — for the next prompt. */
  readonly unread?: Uint8Array;
}

export function joinBytes(parts: readonly Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/** `handed`: writes still unacked at `pty:exit` — acks precede it (one FIFO), so the run never took them. */
export function ptyRunResult(
  frame: Extract<OwnerToPageFrame, { type: 'pty:exit' }>,
  handed: readonly Uint8Array[],
): PtyRunResult {
  if (frame.error !== undefined) throw new Error(frame.error);
  if (!Number.isSafeInteger(frame.code) || frame.code < 0) {
    throw new TypeError(
      `pty:exit shell status must be a non-negative safe integer; received ${frame.code}`,
    );
  }
  // Validate physical exit without deriving independent shell status (ADR-0257).
  shellCommandExitCode(frame.exit);
  const parts = frame.unread === undefined ? [...handed] : [frame.unread, ...handed];
  const unread = joinBytes(parts);
  return { exitCode: frame.code, exit: frame.exit, ...(unread.length > 0 ? { unread } : {}) };
}
