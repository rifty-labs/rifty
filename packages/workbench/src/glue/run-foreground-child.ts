/**
 * Shared foreground child-process driver (ADR-0225/0230).
 *
 * The single place that owns the foreground machinery the owner's `node <file>`
 * executor and the `.bin` executor both need: stdin read on the child's demand,
 * stdout/stderr, SIGTERM, live resize, and settle-on-exit. The exit listener is
 * registered before pre-abort kill because kill may emit exit synchronously.
 *
 * A server child's child→owner messages (`rifty:node-listening`) are wired via
 * `onMessage`; a plain run-to-completion bin child omits it. NOT a fit for the
 * dev-server child (it resolves on a `rifty:dev-ready` MESSAGE, not exit, and
 * returns a handle, not a number) — that keeps its own driver.
 */
import type { SignalName } from '@riftydev/io';
import {
  type CommandContext,
  type ProcessExit,
  ShellCommandLifecycleError,
  type StdinReader,
} from '@riftydev/shell';
import { bindChildTerminalResize } from './child-terminal.ts';
import { endProgram } from './foreground-programs.ts';
import { processExitFromChildEvent } from './process-exit.ts';

/** Read-side of a worker stdio stream (subset of `@riftydev/io` `Readable`). */
export interface ForegroundReadable {
  on(event: 'data', listener: (chunk: unknown) => void): unknown;
}

/**
 * The foreground child surface the driver needs — a subset of
 * `WorkerProcessHandle`. `on('message')` is consulted only when `onMessage` is
 * passed (a server child); a run-to-completion bin child never sends messages.
 */
export interface ForegroundChildHandle {
  stdout(): ForegroundReadable;
  stderr(): ForegroundReadable;
  /** fd 0 reads `source` as the child reads, nothing ahead (kernel `attachStdin`); returns the detach. */
  attachStdin(source: StdinReader, fail: (error: unknown) => void): () => void;
  on(event: 'exit', listener: (code?: unknown, signal?: unknown) => void): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  onListeningControl?: (listener: (control: ForegroundListeningControl) => void) => unknown;
  /** The child's terminal mode events, a descendant's with its pid (`control:tty-mode`, ADR-0619). */
  onTtyMode?: (listener: (mode: boolean | 'start' | 'reset', pid?: number) => void) => unknown;
  resize(cols: number, rows: number): unknown;
  kill(signal?: string): unknown;
  signalTree(signal: SignalName): unknown;
}

export interface ForegroundListeningControl {
  readonly pid: number;
  readonly ports: number[];
  readonly previewScope?: string;
}

export interface ForegroundChildOpts {
  /** Optional guest JSON IPC hook; never used for runtime lifecycle control. */
  readonly onMessage?: (message: unknown) => void;
  /** Private runtime listening/port-removal control; never a guest `'message'`. */
  readonly onListening?: (control: ForegroundListeningControl) => void;
  /** Run once on exit, BEFORE the promise resolves (e.g. preview-registry remove). */
  readonly onExit?: () => void;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function outputChunk(chunk: unknown): string | Uint8Array | null {
  if (typeof chunk === 'string') return chunk;
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  return null;
}

/**
 * Drive a foreground child to completion: stream its stdout/stderr to `ctx`,
 * hand it the terminal's signals, end it on `ctx.signal` abort, and resolve with
 * its exact exit. The worker's own exit settles the promise, never the abort.
 */
export function runForegroundChild(
  handle: ForegroundChildHandle,
  ctx: CommandContext,
  opts: ForegroundChildOpts = {},
): Promise<ProcessExit> {
  return new Promise<ProcessExit>((resolve, reject) => {
    // The shell snapshots bytes for pipes and redirects, and decodes only for display.
    let outputClosed = false;
    const forward = (writer: CommandContext['stdout']) => (chunk: unknown) => {
      if (outputClosed) return;
      const data = outputChunk(chunk);
      if (data?.length) writer.write(data);
    };
    handle.stdout().on('data', forward(ctx.stdout));
    handle.stderr().on('data', forward(ctx.stderr));
    if (opts.onMessage) handle.on('message', opts.onMessage);
    if (opts.onListening) {
      if (handle.onListeningControl === undefined) {
        throw new Error('foreground child lacks private listening control');
      }
      handle.onListeningControl(opts.onListening);
    }

    // Detached, the child's read in flight is withdrawn: the run's next reader gets those bytes.
    let detachInput: (() => void) | undefined;
    const stopInput = (): void => {
      const detach = detachInput;
      detachInput = undefined;
      detach?.();
    };

    // The child's terminal mode, and on its end Node's restore at exit plus the
    // interactive shell's after a signal death: the mode it was spawned in.
    const tty = ctx.terminalInput;
    const spawnedRaw = tty?.raw;
    let ttyRestored = false;
    const restoreTty = (): void => {
      if (ttyRestored || tty === undefined || spawnedRaw === undefined) return;
      ttyRestored = true;
      tty.setRaw(spawnedRaw);
    };
    // The modes Node keeps per process (the root: no pid; a descendant's events arrive relayed
    // with its pid): at its start, which its reset restores (ResetStdio; none after a SIGKILL
    // death), and before its raw, which its setRawMode(false) restores (libuv orig_termios).
    // The root's start is the spawn-time mode above.
    const saved = new Map<number | undefined, { start?: boolean; beforeRaw?: boolean }>();
    if (tty)
      handle.onTtyMode?.((mode, pid) => {
        if (ttyRestored) return;
        const own = saved.get(pid) ?? {};
        saved.set(pid, own);
        if (mode === 'start') {
          if (pid !== undefined) own.start = tty.raw;
        } else if (mode === 'reset') {
          saved.delete(pid);
          if (own.start !== undefined) tty.setRaw(own.start);
        } else if (mode) {
          own.beforeRaw = tty.raw;
          tty.setRaw(true);
        } else tty.setRaw(own.beforeRaw ?? false);
      });

    let unsubscribeResize: (() => void) | undefined;
    const stopResize = (): void => {
      const unsubscribe = unsubscribeResize;
      unsubscribeResize = undefined;
      unsubscribe?.();
    };

    const signal = ctx.signal;
    const lifecycleErrors: Error[] = [];
    let promiseSettled = false;
    const resolveOnce = (exit: ProcessExit): void => {
      if (promiseSettled) return;
      promiseSettled = true;
      resolve(exit);
    };
    const rejectLifecycleOnce = (): void => {
      if (promiseSettled) return;
      promiseSettled = true;
      if (lifecycleErrors.length === 1) reject(lifecycleErrors[0]);
      else reject(new AggregateError(lifecycleErrors, 'foreground child lifecycle failed'));
    };
    let exited = false;
    const leaveForeground = ctx.foreground?.join((sent) => handle.signalTree(sent));
    let aborted = signal?.aborted === true;
    let controlFailed = false;
    let killSent = false;
    const failWithoutExit = (error: unknown): void => {
      stopInput();
      restoreTty();
      lifecycleErrors.push(asError(error));
      outputClosed = true;
      signal?.removeEventListener('abort', onAbort);
      ending?.cancel();
      leaveForeground?.(null);
      try {
        stopResize();
      } catch (cleanupError) {
        lifecycleErrors.push(asError(cleanupError));
      }
      rejectLifecycleOnce();
    };
    const peerEvents = handle as unknown as {
      on(event: 'peererror', listener: (error: unknown) => void): unknown;
    };
    peerEvents.on('peererror', (error) => {
      if (exited || promiseSettled) return;
      stopInput();
      restoreTty();
      const cause = asError(error);
      lifecycleErrors.push(new ShellCommandLifecycleError(cause.message, { cause }));
      outputClosed = true;
      signal?.removeEventListener('abort', onAbort);
      ending?.cancel();
      leaveForeground?.(null);
      try {
        stopResize();
      } catch (cleanupError) {
        lifecycleErrors.push(asError(cleanupError));
      }
      try {
        opts.onExit?.();
      } catch (cleanupError) {
        lifecycleErrors.push(asError(cleanupError));
      }
      rejectLifecycleOnce();
    });
    let ending: ReturnType<typeof endProgram> | undefined;
    const requestKill = (hard: boolean): void => {
      if (killSent || exited) return;
      killSent = true;
      try {
        let accepted: boolean;
        if (hard) accepted = handle.kill('SIGTERM') !== false;
        else {
          ending = endProgram(handle, ctx.foreground?.ending ?? 'SIGTERM');
          accepted = ending.accepted;
          if (exited) ending.cancel();
        }
        if (!accepted && !exited) {
          failWithoutExit(new Error('foreground child closed without an exit event'));
        }
      } catch (error) {
        failWithoutExit(error);
      }
    };
    const onAbort = (): void => {
      aborted = true;
      // Output stays open until `'exit'`: the kernel delivers every byte the
      // child had already written before the terminal cut, and that final
      // crash stack or shutdown line belongs on the terminal. `'exit'` is the
      // point the run is over, and it closes output there.
      stopInput();
      try {
        stopResize();
      } catch (error) {
        lifecycleErrors.push(asError(error));
      }
      requestKill(false);
    };

    // Register the exit listener BEFORE acting on an already-aborted signal:
    // `kill()` emits `'exit'` synchronously, so a pre-aborted run would otherwise
    // lose the event → the promise never resolves (+ `onExit` never fires).
    handle.on('exit', (code, exitSignal) => {
      if (exited) return;
      exited = true;
      ending?.cancel();
      stopInput();
      restoreTty();
      outputClosed = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        stopResize();
      } catch (error) {
        lifecycleErrors.push(asError(error));
      }
      leaveForeground?.(typeof exitSignal === 'string' ? exitSignal : null);
      try {
        opts.onExit?.();
      } catch (error) {
        lifecycleErrors.push(asError(error));
      }
      let exit: ProcessExit | undefined;
      try {
        exit = processExitFromChildEvent(code, exitSignal);
      } catch (error) {
        lifecycleErrors.push(asError(error));
      }
      if (lifecycleErrors.length === 0 && exit) resolveOnce(exit);
      else rejectLifecycleOnce();
    });

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    unsubscribeResize = bindChildTerminalResize(
      handle,
      ctx,
      () => !exited && !aborted && !controlFailed,
      inputFailed,
    );

    if (!exited && !aborted && !controlFailed && ctx.stdin) {
      try {
        detachInput = handle.attachStdin(ctx.stdin, inputFailed);
      } catch (error) {
        inputFailed(error);
      }
    }

    function inputFailed(error: unknown): void {
      if (exited || controlFailed) return;
      controlFailed = true;
      outputClosed = true;
      stopInput();
      lifecycleErrors.push(asError(error));
      requestKill(true);
    }
  });
}
