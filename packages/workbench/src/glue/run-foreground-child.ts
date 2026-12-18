/**
 * Shared foreground child-process driver (ADR-0225/0230).
 *
 * The single place that owns the foreground machinery the owner's `node <file>`
 * executor and the `.bin` executor both need: bounded ordered stdin + EOF,
 * stdout/stderr, SIGTERM, live resize, and settle-on-exit. The exit listener is
 * registered before pre-abort kill because kill may emit exit synchronously.
 *
 * A server child's child→owner messages (`rifty:node-listening`) are wired via
 * `onMessage`; a plain run-to-completion bin child omits it. NOT a fit for the
 * dev-server child (it resolves on a `rifty:dev-ready` MESSAGE, not exit, and
 * returns a handle, not a number) — that keeps its own driver.
 */
import { ownForwardedStdin } from '@riftydev/runtime-js/internal';
import {
  type CommandContext,
  type ProcessExit,
  ShellCommandLifecycleError,
  type StdinReader,
} from '@riftydev/shell';
import { bindChildTerminalResize } from './child-terminal.ts';
import { processExitFromChildEvent } from './process-exit.ts';

/** Read-side of a worker stdio stream (subset of `@riftydev/io` `Readable`). */
export interface ForegroundReadable {
  on(event: 'data', listener: (chunk: unknown) => void): unknown;
}

/** Write-side subset of the kernel Worker's real stdin stream. */
export type ForegroundWritable = Parameters<typeof ownForwardedStdin>[0];

/**
 * The foreground child surface the driver needs — a subset of
 * `WorkerProcessHandle`. `on('message')` is consulted only when `onMessage` is
 * passed (a server child); a run-to-completion bin child never sends messages.
 */
export interface ForegroundChildHandle {
  stdout(): ForegroundReadable;
  stderr(): ForegroundReadable;
  stdin(): ForegroundWritable;
  on(event: 'exit', listener: (code?: unknown, signal?: unknown) => void): unknown;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  onListeningControl?: (listener: (control: ForegroundListeningControl) => void) => unknown;
  /** The child's terminal mode events, a descendant's with its pid (`control:tty-mode`, ADR-0619). */
  onTtyMode?: (listener: (mode: boolean | 'start' | 'reset', pid?: number) => void) => unknown;
  resize(cols: number, rows: number): unknown;
  kill(signal?: string): unknown;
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

type PumpStep<T> = { readonly kind: 'value'; readonly value: T } | { readonly kind: 'stopped' };

function untilStopped<T>(operation: Promise<T>, stopped: Promise<void>): Promise<PumpStep<T>> {
  return Promise.race([
    operation.then((value): PumpStep<T> => ({ kind: 'value', value })),
    stopped.then((): PumpStep<T> => ({ kind: 'stopped' })),
  ]);
}

async function pumpForegroundStdin(
  source: StdinReader,
  destination: ReturnType<typeof ownForwardedStdin>,
  stopped: Promise<void>,
  isStopped: () => boolean,
  leave: AbortSignal,
): Promise<void> {
  while (!isStopped()) {
    const read = await untilStopped(
      Promise.resolve().then(() => source.read(leave)),
      stopped,
    );
    if (read.kind === 'stopped' || isStopped()) return;
    const chunk = read.value;
    if (chunk === null) {
      destination.end();
      return;
    }
    const write = new Promise<void>((resolve) => destination.write(chunk, resolve));
    if ((await untilStopped(write, stopped)).kind === 'stopped') return;
  }
}

/**
 * Drive a foreground child to completion: stream its stdout/stderr to `ctx`,
 * kill it on `ctx.signal` abort, and resolve with its exact exit. The worker's
 * own exit (natural or post-kill) settles the promise — abort never resolves
 * here, so a Ctrl-C race that exits 130 still flows through one exit path.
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

    let stopInputResolve = (): void => {};
    let inputStopped = false;
    // A stopped pump withdraws its pending read at once: the run's next reader gets those bytes.
    const leave = new AbortController();
    const inputStop = new Promise<void>((resolveStop) => {
      stopInputResolve = resolveStop;
    });
    const stopInput = (): void => {
      if (inputStopped) return;
      inputStopped = true;
      leave.abort();
      stopInputResolve();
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
    let aborted = signal?.aborted === true;
    let controlFailed = false;
    let killSent = false;
    const failWithoutExit = (error: unknown): void => {
      stopInput();
      restoreTty();
      lifecycleErrors.push(asError(error));
      outputClosed = true;
      signal?.removeEventListener('abort', onAbort);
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
    const requestKill = (): void => {
      if (killSent || exited) return;
      killSent = true;
      try {
        if (handle.kill('SIGTERM') === false && !exited) {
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
      requestKill();
    };

    // Register the exit listener BEFORE acting on an already-aborted signal:
    // `kill()` emits `'exit'` synchronously, so a pre-aborted run would otherwise
    // lose the event → the promise never resolves (+ `onExit` never fires).
    handle.on('exit', (code, exitSignal) => {
      if (exited) return;
      exited = true;
      stopInput();
      restoreTty();
      outputClosed = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        stopResize();
      } catch (error) {
        lifecycleErrors.push(asError(error));
      }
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
        const input = ownForwardedStdin(handle.stdin(), stopInput, inputFailed);
        void pumpForegroundStdin(
          ctx.stdin,
          input,
          inputStop,
          () => inputStopped,
          leave.signal,
        ).catch(inputFailed);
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
      requestKill();
    }
  });
}
