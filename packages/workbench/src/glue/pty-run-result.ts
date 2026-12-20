import { shellCommandExitCode } from '@riftydev/io';
import type { ProcessExit } from '@riftydev/shell';
import type { OwnerToPageFrame } from './pty-protocol.ts';

/** Both shell status and physical final-command provenance carried by pty:exit. */
export interface PtyRunResult {
  readonly exitCode: number;
  readonly exit: ProcessExit;
  /** stdinIsTTY: terminal input no program read, for the next prompt. */
  readonly unread?: Uint8Array;
}

/** `pty:exit.error`: the line failed; its terminal input still goes to the next prompt (bash). */
export class PtyRunError extends Error {
  readonly unread: Uint8Array | undefined;

  constructor(message: string, unread: Uint8Array | undefined) {
    super(message);
    this.unread = unread;
  }
}

export function ptyRunResult(frame: Extract<OwnerToPageFrame, { type: 'pty:exit' }>): PtyRunResult {
  if (frame.error !== undefined) throw new PtyRunError(frame.error, frame.unread);
  if (!Number.isSafeInteger(frame.code) || frame.code < 0) {
    throw new TypeError(
      `pty:exit shell status must be a non-negative safe integer; received ${frame.code}`,
    );
  }
  // Validate physical exit without deriving independent shell status (ADR-0257).
  shellCommandExitCode(frame.exit);
  return {
    exitCode: frame.code,
    exit: frame.exit,
    ...(frame.unread === undefined ? {} : { unread: frame.unread }),
  };
}

/** A write the run ended before the owner took: its ack would have preceded `pty:exit` (one FIFO). */
export class StdinNotTakenError extends Error {}

const INTR = 0x03;

/**
 * A TTY run's end: the owner's unread input, then writes it never took (`unseen`, in order). Those
 * meet the terminal after the run, cooked (a program's exit restores its mode), so an INTR among
 * them flushes everything before it (n_tty isig; reading `^C-after-end`).
 */
export function handOn(unread: Uint8Array | undefined, unseen: readonly Uint8Array[]): Uint8Array {
  let parts = unread === undefined ? [...unseen] : [unread, ...unseen];
  for (let at = unseen.length - 1; at >= 0; at--) {
    const part = unseen[at] as Uint8Array;
    const intr = part.lastIndexOf(INTR);
    if (intr < 0) continue;
    parts = [part.subarray(intr + 1), ...unseen.slice(at + 1)];
    break;
  }
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
