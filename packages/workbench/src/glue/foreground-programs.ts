import type { SignalName } from '@riftydev/io';
import { clearTimeout, setTimeout } from '@riftydev/io/internal';
import { type ForegroundSignals, SHELL_IGNORES } from '@riftydev/shell';

/** How long a stopped or hung-up program may take to end by its own listener. */
export const STOP_GRACE_MS = 2_000;

/** The programs in a run's foreground: the terminal's keys signal them, not the run. */
export class ForegroundPrograms implements ForegroundSignals {
  readonly #programs = new Set<(signal: SignalName) => void>();
  readonly #abortRun: () => void;
  ending: SignalName = 'SIGTERM';

  constructor(abortRun: () => void) {
    this.#abortRun = abortRun;
  }

  /** With no program there (a builtin, a loop between two commands) the line itself ends. */
  send(signal: SignalName): void {
    if (this.#programs.size === 0) {
      if (!SHELL_IGNORES.has(signal)) this.#abortRun();
    } else for (const deliver of [...this.#programs]) deliver(signal);
  }

  /** Its terminal closed. */
  hangUp(): void {
    this.ending = 'SIGHUP';
    this.#abortRun();
  }

  join(deliver: (signal: SignalName) => void): (diedOf: string | null) => void {
    this.#programs.add(deliver);
    return (diedOf) => {
      this.#programs.delete(deliver);
      // As bash: a program that dies of the interrupt takes the rest of its line with it.
      if (diedOf === 'SIGINT' && this.#programs.size === 0) this.#abortRun();
    };
  }
}

/** Ends a program: its listener first, the hard end after {@link STOP_GRACE_MS}. */
export function endProgram(
  handle: { signalTree(signal: SignalName): unknown; kill(signal?: string): unknown },
  signal: SignalName,
): { readonly accepted: boolean; cancel(): void } {
  const accepted = handle.signalTree(signal) !== false;
  const timer = accepted ? setTimeout(() => handle.kill('SIGKILL'), STOP_GRACE_MS) : undefined;
  return { accepted, cancel: () => clearTimeout(timer) };
}
