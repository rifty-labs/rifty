import type { ProcessExit, ShellCompletionResult } from '@riftydev/shell';
import { PtyRunError } from '../glue/pty-run-result.ts';
import { ClosedHandleError, ProjectBusyError, StdinClosedError } from './errors.ts';
import { type Deferred, deferred } from './project-terminal-deferred.ts';
import {
  type ProjectTerminalSnapshot,
  ownProjectTerminalSnapshot,
} from './project-terminal-state.ts';
export { ClosedHandleError, ProjectBusyError, StdinClosedError } from './errors.ts';
export type { ProjectTerminalSnapshot } from './project-terminal-state.ts';

export interface ProjectTerminalPortState {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface ProjectTerminalExecOptions {
  readonly cols: number;
  readonly rows: number;
  readonly isTTY: boolean;
  readonly stdinIsTTY?: true;
  readonly typedAhead?: Uint8Array;
  readonly onChunk: (chunk: string, stream: 'stdout' | 'stderr') => void;
  readonly onStart?: (rid: string) => void;
}

export interface ProjectTerminalPort {
  readonly closed: Promise<unknown>;
  isAlive(): boolean;
  openSession(sid: string, initialState?: ProjectTerminalPortState): Promise<void>;
  snapshot(sid: string): ProjectTerminalSnapshot;
  complete(sid: string, line: string, cursor: number): Promise<ShellCompletionResult | null>;
  execResult(
    sid: string,
    line: string,
    options: ProjectTerminalExecOptions,
  ): Promise<{ readonly exitCode: number; readonly exit: ProcessExit }>;
  writeStdin(sid: string, rid: string, data: Uint8Array): Promise<void>;
  endStdin(sid: string, rid: string): Promise<void>;
  /** An exited `stdinIsTTY` run, behind its writes: the terminal's unread input (ADR-0619). */
  drainInput(sid: string, rid: string): Promise<Uint8Array>;
  resizeSession(sid: string, cols: number, rows: number): Promise<void>;
  resize(sid: string, rid: string, cols: number, rows: number): Promise<void>;
  signal(sid: string, rid: string): void;
  closeSession(sid: string, cancellation?: Error): Promise<void>;
}

export interface ProjectTerminalRun {
  readonly ready: Promise<void>;
  /** Owner-authored shell status; independent from the exact physical exit (ADR-0341). */
  readonly exitCode: Promise<number>;
  readonly exited: Promise<ProcessExit>;
  /**
   * `stdinIsTTY` run: terminal input no program read (lines, the pending line, raw bytes), after
   * its exit — the next prompt's input, as bash's readline reads it; `write()`s after the exit
   * join it. Empty otherwise or on a hang-up. `close()` settles after it.
   */
  readonly unread: Promise<Uint8Array>;
  stop(): Promise<ProcessExit>;
  close(): Promise<ProcessExit>;
}

export interface ProjectTerminalAdmission {
  readonly ptySid: string;
  readonly ptyRid: string;
}

const runAdmissions = new WeakMap<ProjectTerminalRun, Promise<ProjectTerminalAdmission>>();

/** Package-internal PTY actor admission; never reconstructed by a consumer. */
export function projectTerminalAdmission(
  run: ProjectTerminalRun,
): Promise<ProjectTerminalAdmission> {
  const admission = runAdmissions.get(run);
  return admission ?? Promise.reject(new TypeError('Unknown ProjectTerminal run'));
}

export interface ProjectTerminal {
  snapshot(): ProjectTerminalSnapshot;
  complete(line: string, cursor: number): Promise<ShellCompletionResult | null>;
  /**
   * `stdinIsTTY: true`: fd 0 is this terminal, keys reach the run. Default: a pipe (ADR-0619).
   * `typedAhead` (with it): input typed before the run that the prompt did not consume (the rest
   * of an earlier `unread` after the line it ran); held unechoed as one line, as n_tty does.
   */
  run(
    line: string,
    options?: { readonly stdinIsTTY?: true; readonly typedAhead?: Uint8Array },
  ): ProjectTerminalRun;
  write(data: string | Uint8Array): Promise<void>;
  end(): Promise<void>;
  resize(cols: number, rows: number): Promise<void>;
  attach(listener: (chunk: string, stream: 'stdout' | 'stderr') => void): () => void;
  close(): Promise<void>;
}

/** A port call's outcome as a promise, a synchronous throw included. */
function attempt<T>(call: () => Promise<T>): Promise<T> {
  try {
    return call();
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

export function createProjectTerminal(_options: {
  readonly id: string;
  readonly port: ProjectTerminalPort;
  readonly initialState?: ProjectTerminalPortState;
}): ProjectTerminal {
  const { id, port, initialState } = _options;
  if (typeof id !== 'string' || id.length === 0) {
    throw new TypeError('Project terminal id must be a non-empty string');
  }

  type InputOperation = {
    readonly kind: 'data' | 'eof';
    readonly data?: Uint8Array;
    readonly deferred: Deferred<void>;
  };
  type ResizeOperation = {
    readonly cols: number;
    readonly rows: number;
    readonly waiters: readonly Deferred<void>[];
  };
  type PendingResize = {
    cols: number;
    rows: number;
    readonly waiters: Deferred<void>[];
  };
  type RunLifecycle =
    | 'claimed'
    | 'admitted'
    | 'stopping'
    | 'session-closing'
    | 'settled'
    | 'released';
  type RunState = {
    readonly line: string;
    readonly admission: Deferred<ProjectTerminalAdmission>;
    readonly ready: Deferred<void>;
    readonly exitCode: Deferred<number>;
    readonly exited: Deferred<ProcessExit>;
    readonly unread: Deferred<Uint8Array>;
    readonly tty: boolean;
    /** TTY run exited: its writes still reach its terminal, then the drain marker (ADR-0619). */
    ending: boolean;
    /** Keys written after the drain marker: the prompt's, after the drained input. */
    late: Uint8Array[] | null;
    handle: ProjectTerminalRun;
    lifecycle: RunLifecycle;
    rid: string | null;
    exit: ProcessExit | null;
    stopOutcome: Deferred<ProcessExit> | null;
    stopPromise: Promise<ProcessExit> | null;
    closePromise: Promise<ProcessExit> | null;
    stdinEnded: boolean;
    eofPromise: Promise<void> | null;
    readonly inputQueue: InputOperation[];
    inputInFlight: InputOperation | null;
    preAdmissionResize: PendingResize | null;
    readonly resizeQueue: ResizeOperation[];
    resizeInFlight: ResizeOperation | null;
  };

  const listeners = new Set<(chunk: string, stream: 'stdout' | 'stderr') => void>();
  const textEncoder = new TextEncoder();
  let dimensions = { cols: 80, rows: 24 };
  let idleResizeTail: Promise<void> = Promise.resolve();
  const idleResizeWaiters = new Set<Deferred<void>>();
  let active: RunState | null = null;
  // Any run failure while a Stop is still pending is that Stop's result (`stop()`/`exited`), not a close's.
  const stopFailures = new WeakSet<Error>();
  let terminalClosed = false;
  let terminalClosing = false;
  let terminalCloseCancellation: ClosedHandleError | null = null;
  let terminalFailure: ClosedHandleError | null = null;
  let terminalClosePromise: Promise<void> | null = null;

  function errorFrom(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  function closedError(cause?: unknown): ClosedHandleError {
    return terminalFailure ?? new ClosedHandleError(`Project terminal ${id}`, cause);
  }

  function assertOpen(): void {
    if (!port.isAlive() && terminalFailure === null) {
      failTerminal(new ClosedHandleError(`Project terminal ${id}`, 'owner is not alive'));
    }
    if (terminalFailure !== null) throw terminalFailure;
    if (terminalClosing || terminalClosed) throw closedError();
  }

  function rejectInput(state: RunState, error: Error): void {
    const queued = state.inputQueue.splice(0);
    state.inputInFlight = null;
    for (const operation of queued) operation.deferred.reject(error);
  }

  /** A TTY run's exit: its terminal takes writes until the drain marker. A pipe's input is rejected. */
  function takeOver(state: RunState, error: Error): void {
    if (state.tty && state.rid !== null && state.lifecycle !== 'session-closing') {
      state.ending = true;
      pumpInput(state);
    } else {
      rejectInput(state, error);
      state.unread.resolve(new Uint8Array(0));
    }
  }

  /** Writes acked: the marker follows them; the owner's answer, then later writes, are the prompt's. */
  function drain(state: RunState, rid: string): void {
    state.ending = false;
    state.late = [];
    const drained = attempt(() => port.drainInput(id, rid));
    const take = (unread: Uint8Array): Uint8Array => {
      const bytes = Uint8Array.from([unread, ...(state.late ?? [])].flatMap((part) => [...part]));
      state.late = null;
      if (terminalClosing || terminalFailure !== null) return new Uint8Array(0); // a hang-up drops it
      const intr = bytes.lastIndexOf(0x03); // n_tty isig at the prompt: a late ^C flushes all before it
      return intr < unread.length ? bytes : bytes.slice(intr + 1);
    };
    state.unread.resolve(drained.then(take, () => take(new Uint8Array(0))));
  }

  /** Close or hang-up: input is refused; an ending run's marker still goes (its answer is dropped). */
  function dropInput(state: RunState, error: Error): void {
    rejectInput(state, error);
    if (state.ending) pumpInput(state);
  }

  function rejectResizes(state: RunState, error: Error): void {
    const preAdmission = state.preAdmissionResize;
    state.preAdmissionResize = null;
    if (preAdmission !== null) {
      for (const waiter of preAdmission.waiters) waiter.reject(error);
    }
    const queued = state.resizeQueue.splice(0);
    state.resizeInFlight = null;
    for (const operation of queued) {
      for (const waiter of operation.waiters) waiter.reject(error);
    }
  }

  function failRun(state: RunState, error: Error): void {
    if (state.lifecycle !== 'released') state.lifecycle = 'settled';
    state.admission.reject(error);
    state.stopOutcome?.reject(error);
    state.ready.reject(error);
    state.exitCode.reject(error);
    state.exited.reject(error);
    if (!state.ending && state.late === null) {
      state.unread.resolve(new Uint8Array(0));
      rejectInput(state, error);
    }
    rejectResizes(state, error);
  }

  function failTerminal(error: ClosedHandleError, runError: Error = error): void {
    if (terminalFailure !== null || terminalClosed) return;
    terminalFailure = error;
    terminalClosing = true;
    listeners.clear();
    for (const waiter of [...idleResizeWaiters]) {
      idleResizeWaiters.delete(waiter);
      waiter.reject(error);
    }
    const state = active;
    if (state !== null) failRun(state, runError);
    if (state !== null) dropInput(state, runError);
  }

  function activeRun(): RunState {
    assertOpen();
    if (active === null) throw new Error(`Project terminal ${id} has no active run`);
    if (active.lifecycle !== 'claimed' && active.lifecycle !== 'admitted') {
      throw new ClosedHandleError(`Project terminal run ${id}`, active.exit ?? active.lifecycle);
    }
    return active;
  }

  function publishChunk(chunk: string, stream: 'stdout' | 'stderr'): void {
    for (const listener of [...listeners]) {
      try {
        listener(chunk, stream);
      } catch (error) {
        try {
          globalThis.reportError?.(error);
        } catch {
          // A host callback cannot take ownership of terminal progress.
        }
      }
    }
  }

  function pumpInput(state: RunState): void {
    if (state !== active || state.rid === null || state.inputInFlight !== null) return;
    if (state.lifecycle !== 'admitted' && !state.ending) return;
    const operation = state.inputQueue[0];
    if (operation === undefined) {
      if (state.ending) drain(state, state.rid);
      return;
    }
    state.inputInFlight = operation;
    const rid = state.rid;
    const acknowledged = attempt(() =>
      operation.kind === 'data'
        ? port.writeStdin(id, rid, new Uint8Array(operation.data as Uint8Array))
        : port.endStdin(id, rid),
    );
    void acknowledged.then(
      () => {
        if (state.inputInFlight !== operation) return;
        state.inputInFlight = null;
        if (state.inputQueue[0] === operation) state.inputQueue.shift();
        operation.deferred.resolve(undefined);
        pumpInput(state);
      },
      (error: unknown) => {
        if (state.inputInFlight === operation) dropInput(state, errorFrom(error));
      },
    );
  }

  function pumpResize(state: RunState): void {
    if (
      state !== active ||
      state.lifecycle !== 'admitted' ||
      state.rid === null ||
      state.resizeInFlight !== null
    ) {
      return;
    }
    const operation = state.resizeQueue[0];
    if (operation === undefined) return;
    state.resizeInFlight = operation;
    const rid = state.rid;
    const acknowledged = attempt(() => port.resize(id, rid, operation.cols, operation.rows));
    void acknowledged.then(
      () => {
        if (state.resizeInFlight !== operation) return;
        state.resizeInFlight = null;
        if (state.resizeQueue[0] === operation) state.resizeQueue.shift();
        dimensions = { cols: operation.cols, rows: operation.rows };
        for (const waiter of operation.waiters) waiter.resolve(undefined);
        pumpResize(state);
      },
      (error: unknown) => {
        if (state.resizeInFlight !== operation) return;
        rejectResizes(state, errorFrom(error));
      },
    );
  }

  function admit(state: RunState, rid: string): void {
    if (state !== active || terminalFailure !== null || terminalClosed) return;
    if (
      state.lifecycle === 'session-closing' ||
      state.lifecycle === 'settled' ||
      state.lifecycle === 'released'
    ) {
      return;
    }
    if (typeof rid !== 'string' || rid.length === 0) {
      failRun(state, new Error(`Project terminal ${id} received an empty run id`));
      return;
    }
    if (state.rid !== null) {
      if (state.rid !== rid) {
        failRun(state, new Error(`Project terminal ${id} received two run ids`));
      }
      return;
    }
    state.rid = rid;
    const pendingResize = state.preAdmissionResize;
    state.preAdmissionResize = null;
    if (pendingResize !== null) {
      state.resizeQueue.push({
        cols: pendingResize.cols,
        rows: pendingResize.rows,
        waiters: pendingResize.waiters,
      });
    }
    if (state.lifecycle === 'stopping') {
      try {
        port.signal(id, rid);
      } catch (error) {
        state.stopOutcome?.reject(errorFrom(error));
      }
      return;
    }
    state.lifecycle = 'admitted';
    state.admission.resolve(Object.freeze({ ptySid: id, ptyRid: rid }));
    state.ready.resolve(undefined);
    pumpInput(state);
    pumpResize(state);
  }

  const openPromise = attempt(() =>
    port.openSession(
      id,
      initialState === undefined
        ? undefined
        : { cwd: initialState.cwd, env: { ...initialState.env } },
    ),
  );
  void openPromise.catch((error: unknown) => {
    const cause = errorFrom(error);
    if (cause === terminalCloseCancellation) {
      const state = active;
      if (state !== null && !state.exited.settled()) failRun(state, cause);
      return;
    }
    failTerminal(new ClosedHandleError(`Project terminal ${id}`, cause), cause);
  });
  void port.closed.then(
    (reason) => failTerminal(new ClosedHandleError(`Project terminal ${id}`, reason)),
    (reason: unknown) => failTerminal(new ClosedHandleError(`Project terminal ${id}`, reason)),
  );

  function enqueueIdleResize(cols: number, rows: number): Promise<void> {
    const waiter = deferred<void>();
    idleResizeWaiters.add(waiter);
    const predecessor = idleResizeTail.catch(() => {});
    idleResizeTail = waiter.promise;
    void predecessor
      .then(async () => {
        if (waiter.settled()) return;
        await openPromise;
        assertOpen();
        if (waiter.settled()) return;
        await port.resizeSession(id, cols, rows);
        if (waiter.settled()) return;
        dimensions = { cols, rows };
        idleResizeWaiters.delete(waiter);
        waiter.resolve(undefined);
      })
      .catch((error: unknown) => {
        if (waiter.settled()) return;
        idleResizeWaiters.delete(waiter);
        waiter.reject(errorFrom(error));
      });
    return waiter.promise;
  }

  function release(state: RunState): void {
    state.lifecycle = 'released';
    if (active === state) active = null;
  }

  function closeRun(state: RunState, requestStop: boolean): Promise<ProcessExit> {
    if (state.closePromise !== null) return state.closePromise;
    const closing = deferred<ProcessExit>();
    state.closePromise = closing.promise;
    const outcome = attempt(() => (requestStop ? state.handle.stop() : state.exited.promise));
    void outcome.then(
      async (exit) => {
        await state.unread.promise;
        release(state);
        closing.resolve(exit);
      },
      async (error: unknown) => {
        if (requestStop && !state.exited.settled()) {
          await state.exited.promise.catch(() => {});
        }
        await state.unread.promise;
        release(state);
        closing.reject(errorFrom(error));
      },
    );
    return closing.promise;
  }

  function createRun(
    line: string,
    stdinIsTTY: boolean,
    typedAhead?: Uint8Array,
  ): ProjectTerminalRun {
    const admission = deferred<ProjectTerminalAdmission>();
    const ready = deferred<void>();
    const exitCode = deferred<number>();
    const exited = deferred<ProcessExit>();
    const unread = deferred<Uint8Array>();
    const idleBarrier = Promise.all([...idleResizeWaiters].map((waiter) => waiter.promise)).then(
      () => undefined,
    );
    const handle: ProjectTerminalRun = {
      ready: ready.promise,
      exitCode: exitCode.promise,
      exited: exited.promise,
      unread: unread.promise,
      stop() {
        if (state.stopPromise !== null) return state.stopPromise;
        if (
          state.lifecycle === 'session-closing' ||
          state.lifecycle === 'settled' ||
          state.lifecycle === 'released'
        ) {
          state.stopPromise = state.exited.promise;
          return state.stopPromise;
        }
        state.lifecycle = 'stopping';
        const stopOutcome = deferred<ProcessExit>();
        state.stopOutcome = stopOutcome;
        state.stopPromise = stopOutcome.promise;
        const controlError = new ClosedHandleError(`Project terminal run ${id}`, 'stop requested');
        if (state.rid === null) {
          state.admission.reject(controlError);
          state.ready.reject(controlError);
        }
        // A kill does not flush a terminal's input (bash: the next prompt reads it); a pipe's closes.
        if (!state.tty) rejectInput(state, controlError);
        rejectResizes(state, controlError);
        if (state.rid !== null) {
          try {
            port.signal(id, state.rid);
          } catch (error) {
            stopOutcome.reject(errorFrom(error));
            return stopOutcome.promise;
          }
        }
        return stopOutcome.promise;
      },
      close() {
        return closeRun(state, true);
      },
    };
    const state: RunState = {
      line,
      admission,
      ready,
      exitCode,
      exited,
      unread,
      tty: stdinIsTTY,
      ending: false,
      late: null,
      handle,
      lifecycle: 'claimed',
      rid: null,
      exit: null,
      stopOutcome: null,
      stopPromise: null,
      closePromise: null,
      stdinEnded: false,
      eofPromise: null,
      inputQueue: [],
      inputInFlight: null,
      preAdmissionResize: null,
      resizeQueue: [],
      resizeInFlight: null,
    };
    runAdmissions.set(handle, admission.promise);
    active = state;

    void Promise.all([openPromise, idleBarrier]).then(
      () => {
        if (
          active !== state ||
          terminalFailure !== null ||
          terminalClosing ||
          terminalClosed ||
          state.lifecycle === 'session-closing'
        ) {
          return;
        }
        const result = attempt(() =>
          port.execResult(id, line, {
            cols: dimensions.cols,
            rows: dimensions.rows,
            isTTY: true,
            ...(stdinIsTTY ? { stdinIsTTY: true as const } : {}),
            ...(stdinIsTTY && typedAhead?.length ? { typedAhead } : {}),
            onChunk: publishChunk,
            onStart: (rid) => admit(state, rid),
          }),
        );
        void result.then(
          (terminal) => {
            const ended = new ClosedHandleError(`Project terminal run ${id}`, terminal.exit);
            takeOver(state, ended);
            state.lifecycle = 'settled';
            state.exit = terminal.exit;
            if (state.rid === null) {
              const failure = new Error(`Project terminal ${id} exited before owner run admission`);
              state.admission.reject(failure);
              state.ready.reject(failure);
            }
            rejectResizes(state, ended);
            state.stopOutcome?.resolve(terminal.exit);
            state.exitCode.resolve(terminal.exitCode);
            state.exited.resolve(terminal.exit);
          },
          (error: unknown) => {
            const failure = errorFrom(error);
            if (failure instanceof PtyRunError) takeOver(state, failure);
            if (state.stopOutcome?.settled() === false) stopFailures.add(failure);
            failRun(state, failure);
          },
        );
      },
      (error: unknown) => {
        if (active === state) failRun(state, errorFrom(error));
      },
    );

    return handle;
  }

  const terminal: ProjectTerminal = {
    snapshot() {
      assertOpen();
      return ownProjectTerminalSnapshot(port.snapshot(id));
    },

    complete(line, cursor) {
      try {
        assertOpen();
      } catch (error) {
        return Promise.reject(errorFrom(error));
      }
      return openPromise.then(() => {
        assertOpen();
        return port.complete(id, line, cursor);
      });
    },

    run(line, options) {
      assertOpen();
      if (typeof line !== 'string' || line.trim().length === 0) {
        throw new TypeError('Project terminal command must be a non-empty string');
      }
      const ahead = options?.typedAhead;
      if (ahead !== undefined && (!(ahead instanceof Uint8Array) || options?.stdinIsTTY !== true)) {
        throw new TypeError('Project terminal typedAhead must be a Uint8Array with stdinIsTTY');
      }
      if (active !== null) throw new ProjectBusyError(`Project terminal ${id}`);
      return createRun(line, options?.stdinIsTTY === true, ahead && new Uint8Array(ahead));
    },

    write(data) {
      try {
        const bytes = typeof data === 'string' ? textEncoder.encode(data) : new Uint8Array(data);
        if (active?.late) {
          active.late.push(bytes); // after the drain marker: the prompt's keys
          return Promise.resolve();
        }
        // A terminal keeps keys typed while its run stops or ends: its exit hands them on.
        const keeps = active?.tty && (active.lifecycle === 'stopping' || active.ending);
        const state = keeps && active ? active : activeRun();
        if (state.stdinEnded) return Promise.reject(new StdinClosedError());
        const operation: InputOperation = { kind: 'data', data: bytes, deferred: deferred<void>() };
        state.inputQueue.push(operation);
        pumpInput(state);
        return operation.deferred.promise;
      } catch (error) {
        return Promise.reject(errorFrom(error));
      }
    },

    end() {
      try {
        const state = activeRun();
        if (state.eofPromise !== null) return state.eofPromise;
        state.stdinEnded = true;
        const operation: InputOperation = { kind: 'eof', deferred: deferred<void>() };
        state.eofPromise = operation.deferred.promise;
        state.inputQueue.push(operation);
        pumpInput(state);
        return state.eofPromise;
      } catch (error) {
        return Promise.reject(errorFrom(error));
      }
    },

    resize(cols, rows) {
      if (!Number.isSafeInteger(cols) || cols <= 0) {
        throw new RangeError(`Terminal cols must be a positive safe integer; received ${cols}`);
      }
      if (!Number.isSafeInteger(rows) || rows <= 0) {
        throw new RangeError(`Terminal rows must be a positive safe integer; received ${rows}`);
      }
      try {
        assertOpen();
      } catch (error) {
        return Promise.reject(errorFrom(error));
      }
      const state = active;
      if (state === null) return enqueueIdleResize(cols, rows);
      if (state.lifecycle !== 'claimed' && state.lifecycle !== 'admitted') {
        return Promise.reject(
          new ClosedHandleError(`Project terminal run ${id}`, state.exit ?? state.lifecycle),
        );
      }
      const waiter = deferred<void>();
      if (state.rid === null) {
        if (state.preAdmissionResize === null) {
          state.preAdmissionResize = { cols, rows, waiters: [waiter] };
        } else {
          state.preAdmissionResize.cols = cols;
          state.preAdmissionResize.rows = rows;
          state.preAdmissionResize.waiters.push(waiter);
        }
      } else {
        state.resizeQueue.push({ cols, rows, waiters: [waiter] });
        pumpResize(state);
      }
      return waiter.promise;
    },

    attach(listener) {
      assertOpen();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close() {
      if (terminalClosePromise !== null) return terminalClosePromise;
      if (terminalFailure !== null) {
        terminalClosePromise = Promise.reject(terminalFailure);
        void terminalClosePromise.catch(() => {});
        return terminalClosePromise;
      }
      const closeOutcome = deferred<void>();
      terminalClosePromise = closeOutcome.promise;
      terminalClosing = true;
      const closingError = new ClosedHandleError(`Project terminal ${id}`, 'close started');
      terminalCloseCancellation = closingError;
      for (const waiter of [...idleResizeWaiters]) {
        idleResizeWaiters.delete(waiter);
        waiter.reject(closingError);
      }
      const state = active;
      let runClose: Promise<ProcessExit> | null = null;
      if (state !== null) {
        if (
          state.lifecycle === 'claimed' ||
          state.lifecycle === 'admitted' ||
          state.lifecycle === 'stopping'
        ) {
          state.lifecycle = 'session-closing';
          rejectInput(state, closingError);
          rejectResizes(state, closingError);
        }
        dropInput(state, closingError);
        runClose = closeRun(state, false);
      }
      const ownerClose = attempt(() => port.closeSession(id, closingError));
      void (async () => {
        const errors: Error[] = [];
        try {
          await ownerClose;
        } catch (error) {
          const cause = errorFrom(error);
          errors.push(cause);
          if (state !== null && !state.exited.settled()) failRun(state, cause);
        }
        if (state !== null && state.lifecycle === 'session-closing') {
          failRun(state, closingError);
        }
        if (runClose !== null) {
          try {
            await runClose;
          } catch (error) {
            const cause = errorFrom(error);
            if (cause !== closingError && !errors.includes(cause) && !stopFailures.has(cause)) {
              errors.push(cause);
            }
          }
        }
        terminalClosed = true;
        listeners.clear();
        if (errors.length === 1) {
          closeOutcome.reject(errors[0] as Error);
          return;
        }
        if (errors.length > 1) {
          closeOutcome.reject(
            new AggregateError(errors, errors.map((error) => error.message).join('; ')),
          );
          return;
        }
        closeOutcome.resolve(undefined);
      })();
      void Promise.resolve().then(() => {
        if (state !== null && state.rid === null && state.lifecycle === 'session-closing') {
          state.admission.reject(closingError);
          state.ready.reject(closingError);
        }
      });
      return closeOutcome.promise;
    },
  };

  return terminal;
}
