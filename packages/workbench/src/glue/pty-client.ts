/** Page-side client for the owner-resident PTY shell (ADR-0146). */
import type { ShellCompletionResult } from '@riftydev/shell';
import {
  type AckDeadline,
  type PendingPromise,
  type PtyTimerHandle,
  createPtyPendingAuthority,
  deferred,
} from './pty-client-pending.ts';
import { PtyProtocolInvariantError, assertFrameCorrelation } from './pty-frame-correlation.ts';
import type {
  OwnerToPageFrame,
  PageToOwnerFrame,
  PtyDevServer,
  PtyPreview,
  PtyStream,
} from './pty-protocol.ts';
import { PtyRunError, type PtyRunResult, ptyRunResult } from './pty-run-result.ts';
export type { PtyRunResult } from './pty-run-result.ts';

const dec = new TextDecoder('utf-8', { ignoreBOM: true });
const DEFAULT_ACK_TIMEOUT_MS = 60_000;
let ridCounter = 0;

export interface ExecOptions {
  readonly cols: number;
  readonly rows: number;
  readonly isTTY: boolean;
  readonly stdinIsTTY?: true;
  /** stdinIsTTY: input typed before the run that the prompt left (ADR-0619 typeahead). */
  readonly typedAhead?: Uint8Array;
  readonly onChunk: (chunk: string, stream: PtyStream) => void;
  /** Owner-admitted `rid`; lets the caller route controls to the live run. */
  readonly onStart?: (rid: string) => void;
}

/** cwd/env cached on the PAGE from the latest `pty:exit` of a session. */
export interface PtySessionSnapshot {
  readonly cwd: string;
  readonly env: Record<string, string>;
}

type DeferredVoid = PendingPromise<void>;
type StdinOperation = DeferredVoid &
  (
    | { readonly kind: 'data'; readonly opId: string; readonly data: Uint8Array }
    | { readonly kind: 'eof'; readonly opId: string }
  );
type PendingRun = {
  readonly sid: string;
  readonly rid: string;
  readonly resolve: (result: PtyRunResult) => void;
  readonly reject: (error: Error) => void;
  readonly onChunk: ExecOptions['onChunk'];
  readonly onStart: ExecOptions['onStart'];
  readonly stdinQueue: StdinOperation[];
  /** stdinIsTTY: after its exit its terminal takes writes until `drainInput` (ADR-0619). */
  readonly tty: boolean;
  exited?: true;
  drain?: PendingPromise<Uint8Array> & { sent?: true };
  admitted: boolean;
  admissionCallbackFailed: boolean;
  stdinInFlight?: StdinOperation;
  stdinEnded: boolean;
  eofPromise?: Promise<void>;
} & AckDeadline;
type PendingResize = {
  readonly sid: string;
  readonly rid: string;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
} & AckDeadline;
type PendingSessionResize = Omit<PendingResize, 'rid'>;
type PendingClose = DeferredVoid & { readonly opId: string };
type Complete = ShellCompletionResult | null;
type PendingComplete = PendingPromise<Complete> & { sid: string; len: number; cursor: number };
type PendingReady = DeferredVoid;
type PendingDevConfig = {
  resolve: () => void;
  reject: (err: Error) => void;
} & AckDeadline;
type SessionState = {
  cwd: string;
  env: Record<string, string>;
  readyWaiters: PendingReady[];
  activeRid: string | null;
  opened: boolean;
  closed: boolean;
  /** Initial-open/admission/close outcome unknown; close is the only recovery operation. */
  fence?: Error;
  close?: PendingClose;
  /** Last admitted run authorized to deliver output after its exit. */
  trailing?: { readonly rid: string; readonly sink: ExecOptions['onChunk'] };
};

export interface PtyClientDeps {
  /** Posts a page→owner frame over the kernel IPC channel (wired by realVite). */
  send: (frame: PageToOwnerFrame) => void;
  /** Owner→page dev-server state (ADR-0148 co-resident dev server); the page derives its LIVE pill + preview port. */
  onDevServer?: (frame: PtyDevServer) => void;
  /** Owner→page snapshot of ALL live previewable ports (ADR-0155); the page derives its preview switcher + per-port bridges. */
  onPreview?: (frame: PtyPreview) => void;
  /** Package-private fault injection; every finite owner ACK uses this one deadline. */
  ackTimeoutMs?: number;
  timers?: {
    setTimeout(callback: () => void, delayMs: number): PtyTimerHandle;
    clearTimeout(handle: PtyTimerHandle): void;
  };
}

/** Seed cwd/env for a session (restored persisted terminal state, ADR-0146). */
export interface PtyOpenSeed {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
}

export interface PtyClient {
  /** Opens an owner session and seeds its cached cwd/env. */
  openSession(sid: string, seed?: PtyOpenSeed): Promise<void>;
  /** Run one line; streams chunks to `onChunk`, resolves the exit code. */
  exec(sid: string, line: string, opts: ExecOptions): Promise<number>;
  /** Run one line and preserve both shell status and exact physical exit. */
  execResult(sid: string, line: string, opts: ExecOptions): Promise<PtyRunResult>;
  complete(sid: string, line: string, cursor: number): Promise<Complete>;
  writeStdin(sid: string, rid: string, data: Uint8Array): Promise<void>;
  endStdin(sid: string, rid: string): Promise<void>;
  /** An exited TTY run: after its queued writes, the prompt takes its terminal's unread input. */
  drainInput(sid: string, rid: string): Promise<Uint8Array>;
  resizeSession(sid: string, cols: number, rows: number): Promise<void>;
  resize(sid: string, rid: string, cols: number, rows: number): Promise<void>;
  signal(sid: string, rid: string): void;
  closeSession(sid: string, cancellation?: Error): Promise<void>;
  /** Ask the owner to re-publish dev-server state (explorer-reflects-owner-tree handshake on subscribe/reload). */
  requestDevServer(): void;
  /** Ask the owner to re-publish the preview-port set (subscribe handshake, ADR-0155; never a one-shot push). */
  requestPreview(): void;
  /** Tell the owner the current preset's dev-server config (ADR-0148 co-resident dev server). */
  setDevConfig(config: {
    templateId: string;
    slug: string;
    setup: 'instant' | 'from-scratch';
  }): Promise<void>;
  /** Cached cwd/env for a session (from the last `pty:exit`). */
  snapshot(sid: string): PtySessionSnapshot;
  /** Feed an owner→page frame (from `handle.on('message')`). */
  onFrame(frame: OwnerToPageFrame): void;
  /** Owner died: reject every waiter so no caller hangs or reports a real exit. */
  disconnect(error?: Error): void;
}

export function createPtyClient(deps: PtyClientDeps): PtyClient {
  const ackTimeoutMs = deps.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;
  const timers = deps.timers ?? {
    setTimeout: (callback: () => void, delayMs: number) => setTimeout(callback, delayMs),
    clearTimeout: (handle: PtyTimerHandle) => clearTimeout(handle),
  };
  const { armDeadline, disarmDeadline, rejectPending, resolvePending } = createPtyPendingAuthority(
    ackTimeoutMs,
    timers,
  );
  const sessions = new Map<string, SessionState>();
  const runs = new Map<string, PendingRun>();
  const resizes = new Map<string, PendingResize>();
  const sessionResizes = new Map<string, PendingSessionResize>();
  const completions = new Map<string, PendingComplete>();
  const devConfigs = new Map<string, PendingDevConfig>();
  // A timed-out config may still apply after a newer config; only owner restart restores ordering.
  let devConfigFence: Error | null = null;
  let devConfigSeq = 0;
  let operationSeq = 0;
  // Owner death rejects future operations before posting doomed frames.
  let disconnected = false;
  let disconnectError: Error | null = null;

  function disconnectedFailure(message: string): Error {
    return disconnectError ?? new Error(message);
  }

  function session(sid: string): SessionState {
    let s = sessions.get(sid);
    if (!s) {
      s = {
        cwd: '/',
        env: {},
        readyWaiters: [],
        activeRid: null,
        opened: false,
        closed: false,
      };
      sessions.set(sid, s);
    }
    return s;
  }

  function fenceSession(s: SessionState, error: Error): Error {
    s.fence ??= error;
    s.trailing = undefined;
    return s.fence;
  }

  function fenceDevConfigs(error: Error): Error {
    devConfigFence ??= error;
    for (const [id, pending] of devConfigs) {
      devConfigs.delete(id);
      rejectPending(pending, devConfigFence);
    }
    return devConfigFence;
  }

  function operationId(
    prefix: 'resize' | 'session-resize' | 'stdin' | 'close' | 'complete',
  ): string {
    return `${prefix}${++operationSeq}`;
  }

  function controlRun(sid: string, rid: string): PendingRun | undefined {
    const s = sessions.get(sid);
    if (!s || s.closed || s.close || s.fence) return undefined;
    const run = runs.get(rid);
    return run?.sid === sid && !run.admissionCallbackFailed ? run : undefined;
  }

  function acceptsRunCorrelation(state: SessionState | undefined): state is SessionState {
    return !disconnected && state !== undefined && !state.closed && state.fence === undefined;
  }

  function retireTrailing(state: SessionState, rid?: string): void {
    if (rid === undefined || state.trailing?.rid === rid) state.trailing = undefined;
  }

  function runSid(rid: string): string | undefined {
    const active = runs.get(rid);
    if (active && acceptsRunCorrelation(sessions.get(active.sid))) return active.sid;
    for (const [sid, state] of sessions) {
      if (acceptsRunCorrelation(state) && state.trailing?.rid === rid) return sid;
    }
    return undefined;
  }

  function stdinCorrelation(
    opId: string,
  ): { readonly sid: string; readonly rid: string } | undefined {
    for (const run of runs.values()) {
      if (run.stdinInFlight?.opId === opId) return run;
    }
    return undefined;
  }

  function closeCorrelation(opId: string): { readonly sid: string } | undefined {
    for (const [sid, state] of sessions) {
      if (state.close?.opId === opId) return { sid };
    }
    return undefined;
  }

  function rejectCompletions(sid: string, error: Error): void {
    for (const [opId, pending] of completions) {
      if (pending.sid !== sid) continue;
      completions.delete(opId);
      rejectPending(pending, error);
    }
  }

  const correlations = {
    runSid,
    stdin: stdinCorrelation,
    close: closeCorrelation,
    resize: (opId: string) => resizes.get(opId),
    sessionResize: (opId: string) => sessionResizes.get(opId),
    complete: (opId: string) => completions.get(opId),
  };

  function rejectResizes(sid: string, rid: string, error: Error): void {
    for (const [opId, pending] of resizes) {
      if (pending.sid !== sid || pending.rid !== rid) continue;
      resizes.delete(opId);
      rejectPending(pending, error);
    }
  }

  function rejectSessionResizes(sid: string, error: Error): void {
    for (const [opId, pending] of sessionResizes) {
      if (pending.sid !== sid) continue;
      sessionResizes.delete(opId);
      rejectPending(pending, error);
    }
  }

  function rejectStdin(run: PendingRun, error: Error): void {
    const queued = run.stdinQueue.splice(0);
    run.stdinInFlight = undefined;
    for (const operation of queued) rejectPending(operation, error);
  }

  /** The marker follows the run's last write on the one FIFO: order, not time. */
  function sendDrain(run: PendingRun): void {
    if (!run.drain || run.drain.sent || run.stdinQueue.length > 0) return;
    run.drain.sent = true;
    try {
      deps.send({ type: 'pty:drain', sid: run.sid, rid: run.rid });
    } catch (error) {
      finishDrain(run, error instanceof Error ? error : new Error(String(error)));
    }
  }

  function finishDrain(run: PendingRun, outcome: Uint8Array | Error): void {
    if (runs.get(run.rid) !== run) return;
    runs.delete(run.rid);
    const s = sessions.get(run.sid);
    if (s?.activeRid === run.rid) s.activeRid = null;
    if (outcome instanceof Error) {
      run.stdinEnded = true;
      rejectStdin(run, outcome);
      run.drain?.reject(outcome);
    } else run.drain?.resolve(outcome);
  }

  function pumpStdin(run: PendingRun): void {
    if (run.stdinInFlight) return;
    const operation = run.stdinQueue[0];
    if (!operation) {
      sendDrain(run);
      return;
    }
    run.stdinInFlight = operation;
    armDeadline(
      operation,
      `${operation.kind === 'data' ? 'pty:stdin-ack' : 'pty:stdin-ack EOF'} for ${run.sid}/${run.rid}`,
      (error) => {
        if (run.stdinInFlight !== operation) return;
        run.stdinEnded = true;
        rejectStdin(run, error);
        sendDrain(run);
      },
    );
    try {
      if (operation.kind === 'data') {
        deps.send({
          type: 'pty:stdin',
          sid: run.sid,
          rid: run.rid,
          opId: operation.opId,
          data: operation.data,
        });
      } else {
        deps.send({
          type: 'pty:stdin-eof',
          sid: run.sid,
          rid: run.rid,
          opId: operation.opId,
        });
      }
    } catch (error) {
      if (run.stdinInFlight !== operation) return;
      run.stdinQueue.shift();
      run.stdinInFlight = undefined;
      rejectPending(operation, error instanceof Error ? error : new Error(String(error)));
      pumpStdin(run);
    }
  }

  function enqueueStdin(
    run: PendingRun,
    operation: { readonly kind: 'data'; readonly data: Uint8Array } | { readonly kind: 'eof' },
  ): Promise<void> {
    const pending = deferred<void>();
    const queued: StdinOperation =
      operation.kind === 'data'
        ? {
            ...pending,
            kind: 'data',
            opId: operationId('stdin'),
            data: operation.data,
          }
        : { ...pending, kind: 'eof', opId: operationId('stdin') };
    run.stdinQueue.push(queued);
    pumpStdin(run);
    return queued.promise;
  }

  function dimension(value: number, name: 'cols' | 'rows'): number {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`Terminal ${name} must be a positive safe integer; received ${value}`);
    }
    return value;
  }

  function startExec(sid: string, line: string, opts: ExecOptions): Promise<PtyRunResult> {
    if (disconnected) {
      return Promise.reject(
        disconnectedFailure(`ClosedHandleError: owner died before exec ${sid}`),
      );
    }
    const s = session(sid);
    if (s.fence) throw s.fence;
    if (s.closed || s.close) {
      throw new Error(`ClosedHandleError: pty session ${sid} is closed`);
    }
    if (s.activeRid) {
      throw new Error(`ProjectBusyError: pty session ${sid} already running ${s.activeRid}`);
    }
    const cols = dimension(opts.cols, 'cols');
    const rows = dimension(opts.rows, 'rows');
    const rid = `r${++ridCounter}`;
    return new Promise((resolve, reject) => {
      const run: PendingRun = {
        sid,
        rid,
        resolve,
        reject,
        onChunk: opts.onChunk,
        onStart: opts.onStart,
        stdinQueue: [],
        tty: opts.stdinIsTTY === true,
        admitted: false,
        admissionCallbackFailed: false,
        stdinEnded: false,
      };
      runs.set(rid, run);
      s.activeRid = rid;
      armDeadline(run, `pty:run-ready for ${sid}/${rid}`, (error) => {
        if (runs.get(rid) !== run || run.admitted) return;
        runs.delete(rid);
        if (s.activeRid === rid) s.activeRid = null;
        retireTrailing(s, rid);
        const fence = fenceSession(s, error);
        run.stdinEnded = true;
        rejectStdin(run, fence);
        rejectResizes(sid, rid, fence);
        try {
          deps.send({ type: 'pty:signal', sid, rid, signal: 'SIGINT' });
        } catch {
          // Admission timeout remains the public cause; this is best-effort containment.
        }
        run.reject(error);
      });
      try {
        deps.send({
          type: 'pty:exec',
          sid,
          rid,
          line,
          cols,
          rows,
          isTTY: opts.isTTY,
          ...(opts.stdinIsTTY === true ? { stdinIsTTY: true } : {}),
          ...(opts.typedAhead?.length ? { typedAhead: opts.typedAhead } : {}),
        });
      } catch (error) {
        runs.delete(rid);
        if (s.activeRid === rid) s.activeRid = null;
        retireTrailing(s, rid);
        disarmDeadline(run);
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    });
  }

  return {
    openSession(sid: string, seed?: PtyOpenSeed): Promise<void> {
      const s = session(sid);
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure(`ClosedHandleError: owner died before opening ${sid}`),
        );
      }
      if (s.fence) return Promise.reject(s.fence);
      if (s.close || s.closed) {
        return Promise.reject(new Error(`ClosedHandleError: pty session ${sid} is closing`));
      }
      // Cache the seed so snapshot() reflects persisted cwd/env before the first
      // command resolves (terminal-state restore on reload, ADR-0146).
      if (seed?.cwd !== undefined) s.cwd = seed.cwd;
      if (seed?.env !== undefined) s.env = seed.env;
      const pending = deferred<void>();
      s.readyWaiters.push(pending);
      armDeadline(pending, `pty:ready for ${sid}`, (error) => {
        const index = s.readyWaiters.indexOf(pending);
        if (index === -1) return;
        s.readyWaiters.splice(index, 1);
        if (s.opened) {
          pending.reject(error);
          return;
        }
        const fence = fenceSession(s, error);
        pending.reject(fence);
        for (const waiter of s.readyWaiters.splice(0)) rejectPending(waiter, fence);
      });
      try {
        deps.send({
          type: 'pty:open',
          sid,
          ...(seed?.cwd === undefined ? {} : { cwd: seed.cwd }),
          ...(seed?.env === undefined ? {} : { env: seed.env }),
        });
      } catch (error) {
        const idx = s.readyWaiters.indexOf(pending);
        if (idx !== -1) s.readyWaiters.splice(idx, 1);
        rejectPending(pending, error instanceof Error ? error : new Error(String(error)));
      }
      return pending.promise;
    },
    exec(sid: string, line: string, opts: ExecOptions): Promise<number> {
      return startExec(sid, line, opts).then((result) => result.exitCode);
    },
    execResult(sid: string, line: string, opts: ExecOptions): Promise<PtyRunResult> {
      return startExec(sid, line, opts);
    },
    complete(sid: string, line: string, cursor: number): Promise<Complete> {
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure(`ClosedHandleError: owner died before completion ${sid}`),
        );
      }
      const s = sessions.get(sid);
      if (s?.fence) return Promise.reject(s.fence);
      if (!s?.opened || s.closed || s.close) {
        return Promise.reject(new Error(`ClosedHandleError: pty session ${sid} is closed`));
      }
      const opId = operationId('complete');
      const pending: PendingComplete = { ...deferred<Complete>(), sid, len: line.length, cursor };
      completions.set(opId, pending);
      armDeadline(pending, `pty:complete-result for ${sid}/${opId}`, (error) => {
        if (completions.get(opId) !== pending) return;
        completions.delete(opId);
        pending.reject(error);
      });
      try {
        deps.send({ type: 'pty:complete', sid, opId, line, cursor });
      } catch (error) {
        if (completions.get(opId) === pending) {
          completions.delete(opId);
          rejectPending(pending, error instanceof Error ? error : new Error(String(error)));
        }
      }
      return pending.promise;
    },
    writeStdin(sid: string, rid: string, data: Uint8Array): Promise<void> {
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure(`ClosedHandleError: owner died before stdin ${sid}/${rid}`),
        );
      }
      const s = sessions.get(sid);
      if (s?.fence) return Promise.reject(s.fence);
      const run = controlRun(sid, rid);
      if (!run) {
        return Promise.reject(new Error(`ClosedHandleError: pty run ${sid}/${rid} is not active`));
      }
      if (run.stdinEnded) {
        return Promise.reject(new Error(`StdinClosedError: stdin for ${sid}/${rid} has ended`));
      }
      return enqueueStdin(run, { kind: 'data', data });
    },
    endStdin(sid: string, rid: string): Promise<void> {
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure(`ClosedHandleError: owner died before stdin EOF ${sid}/${rid}`),
        );
      }
      const s = sessions.get(sid);
      if (s?.fence) return Promise.reject(s.fence);
      const run = controlRun(sid, rid);
      if (!run) {
        return Promise.reject(new Error(`ClosedHandleError: pty run ${sid}/${rid} is not active`));
      }
      if (run.eofPromise) return run.eofPromise;
      run.stdinEnded = true;
      run.eofPromise = enqueueStdin(run, { kind: 'eof' });
      return run.eofPromise;
    },
    drainInput(sid: string, rid: string): Promise<Uint8Array> {
      const run = runs.get(rid);
      if (disconnected || run?.sid !== sid || !run.exited || run.drain) {
        return Promise.reject(new Error(`ClosedHandleError: pty run ${sid}/${rid} is not ending`));
      }
      run.drain = deferred<Uint8Array>();
      run.stdinEnded = true;
      sendDrain(run);
      return run.drain.promise;
    },
    resizeSession(sid: string, cols: number, rows: number): Promise<void> {
      const validCols = dimension(cols, 'cols');
      const validRows = dimension(rows, 'rows');
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure(`ClosedHandleError: owner died before idle resize ${sid}`),
        );
      }
      const s = session(sid);
      if (s.fence) return Promise.reject(s.fence);
      if (s.closed || s.close) {
        return Promise.reject(new Error(`ClosedHandleError: pty session ${sid} is closing`));
      }
      const opId = operationId('session-resize');
      const pending = deferred<void>();
      const operation: PendingSessionResize = {
        sid,
        resolve: pending.resolve,
        reject: pending.reject,
      };
      sessionResizes.set(opId, operation);
      armDeadline(operation, `pty:session-resize-ack for ${sid}/${opId}`, (error) => {
        if (sessionResizes.get(opId) !== operation) return;
        sessionResizes.delete(opId);
        operation.reject(error);
      });
      try {
        deps.send({
          type: 'pty:session-resize',
          sid,
          opId,
          cols: validCols,
          rows: validRows,
        });
      } catch (error) {
        if (sessionResizes.get(opId) === operation) {
          sessionResizes.delete(opId);
          rejectPending(operation, error instanceof Error ? error : new Error(String(error)));
        }
      }
      return pending.promise;
    },
    resize(sid: string, rid: string, cols: number, rows: number): Promise<void> {
      const validCols = dimension(cols, 'cols');
      const validRows = dimension(rows, 'rows');
      if (disconnected) {
        throw disconnectedFailure(`ClosedHandleError: owner died before resize ${sid}/${rid}`);
      }
      const s = sessions.get(sid);
      if (s?.fence) throw s.fence;
      if (!controlRun(sid, rid)) {
        throw new Error(`ClosedHandleError: pty run ${sid}/${rid} is not active`);
      }
      const opId = operationId('resize');
      const pending = deferred<void>();
      const operation: PendingResize = {
        sid,
        rid,
        resolve: pending.resolve,
        reject: pending.reject,
      };
      resizes.set(opId, operation);
      armDeadline(operation, `pty:resize-ack for ${sid}/${rid}/${opId}`, (error) => {
        if (resizes.get(opId) !== operation) return;
        resizes.delete(opId);
        operation.reject(error);
      });
      try {
        deps.send({ type: 'pty:resize', sid, rid, opId, cols: validCols, rows: validRows });
      } catch (error) {
        if (resizes.get(opId) === operation) {
          resizes.delete(opId);
          rejectPending(operation, error instanceof Error ? error : new Error(String(error)));
        }
      }
      return pending.promise;
    },
    signal(sid: string, rid: string): void {
      if (disconnected) {
        throw disconnectedFailure(`ClosedHandleError: owner died before signal ${sid}/${rid}`);
      }
      const s = sessions.get(sid);
      if (s?.fence) throw s.fence;
      if (!controlRun(sid, rid)) {
        throw new Error(`ClosedHandleError: pty run ${sid}/${rid} is not active`);
      }
      deps.send({ type: 'pty:signal', sid, rid, signal: 'SIGINT' });
    },
    closeSession(sid: string, cancellation?: Error): Promise<void> {
      const s = session(sid);
      if (s.close) return s.close.promise;
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure(`ClosedHandleError: owner died before closing ${sid}`),
        );
      }
      if (s.closed) {
        return Promise.reject(new Error(`ClosedHandleError: pty session ${sid} is closed`));
      }
      const pending = deferred<void>();
      const close: PendingClose = { ...pending, opId: operationId('close') };
      s.close = close;
      const error = cancellation ?? new Error(`ClosedHandleError: pty session ${sid} is closing`);
      for (const waiter of s.readyWaiters.splice(0)) rejectPending(waiter, error);
      rejectSessionResizes(sid, error);
      rejectCompletions(sid, error);
      armDeadline(close, `pty:close-ack for ${sid}/${close.opId}`, (timeout) => {
        if (s.close !== close) return;
        s.close = undefined;
        fenceSession(s, timeout);
        close.reject(timeout);
      });
      try {
        deps.send({ type: 'pty:close', sid, opId: close.opId });
      } catch (error) {
        if (s.close === close) {
          s.close = undefined;
          rejectPending(close, error instanceof Error ? error : new Error(String(error)));
        }
      }
      return close.promise;
    },
    requestDevServer(): void {
      if (disconnected) {
        throw disconnectedFailure('ClosedHandleError: owner died before dev-server request');
      }
      deps.send({ type: 'pty:dev-server-req' });
    },
    requestPreview(): void {
      if (disconnected) {
        throw disconnectedFailure('ClosedHandleError: owner died before preview request');
      }
      deps.send({ type: 'pty:preview-req' });
    },
    setDevConfig(config): Promise<void> {
      if (disconnected) {
        return Promise.reject(
          disconnectedFailure('ClosedHandleError: owner died before dev config'),
        );
      }
      if (devConfigFence) return Promise.reject(devConfigFence);
      const id = `dc${++devConfigSeq}`;
      return new Promise<void>((resolve, reject) => {
        // Only ready/error or certified owner death settles this mutation.
        const pending: PendingDevConfig = { resolve, reject };
        devConfigs.set(id, pending);
        armDeadline(pending, `pty:dev-config-ready for ${id}`, (error) => {
          if (devConfigs.get(id) !== pending) return;
          fenceDevConfigs(error);
        });
        try {
          deps.send({
            type: 'pty:dev-config',
            id,
            templateId: config.templateId,
            slug: config.slug,
            setup: config.setup,
          });
        } catch (cause) {
          const pending = devConfigs.get(id);
          if (!pending) return;
          devConfigs.delete(id);
          rejectPending(pending, cause instanceof Error ? cause : new Error(String(cause)));
        }
      });
    },
    snapshot(sid: string): PtySessionSnapshot {
      const s = sessions.get(sid);
      return s ? { cwd: s.cwd, env: s.env } : { cwd: '/', env: {} };
    },
    onFrame(frame: OwnerToPageFrame): void {
      assertFrameCorrelation(frame, correlations);
      switch (frame.type) {
        case 'pty:ready': {
          const s = sessions.get(frame.sid);
          if (!s || s.fence || s.closed || s.close) return;
          const waiters = s.readyWaiters.splice(0);
          if (frame.error) {
            const error = new Error(frame.error);
            for (const waiter of waiters) rejectPending(waiter, error);
          } else {
            s.opened = true;
            for (const waiter of waiters) resolvePending(waiter);
          }
          return;
        }
        case 'pty:run-ready': {
          const run = runs.get(frame.rid);
          const s = sessions.get(frame.sid);
          if (run?.sid !== frame.sid || run.admitted || !s || s.closed || s.close !== undefined) {
            return;
          }
          disarmDeadline(run);
          run.admitted = true;
          s.trailing = { rid: run.rid, sink: run.onChunk };
          try {
            run.onStart?.(frame.rid);
          } catch (error) {
            run.admissionCallbackFailed = true;
            run.stdinEnded = true;
            const closed = new Error('ClosedHandleError: run start callback failed');
            rejectStdin(run, closed);
            rejectResizes(frame.sid, frame.rid, closed);
            try {
              deps.send({ type: 'pty:signal', sid: frame.sid, rid: frame.rid, signal: 'SIGINT' });
            } catch {
              // The callback failure remains the public cause.
            }
            run.reject(error instanceof Error ? error : new Error(String(error)));
          }
          return;
        }
        case 'pty:chunk': {
          const run = runs.get(frame.rid);
          const state = sessions.get(frame.sid);
          const sink = acceptsRunCorrelation(state)
            ? (run?.onChunk ??
              (state.trailing?.rid === frame.rid ? state.trailing.sink : undefined))
            : undefined;
          sink?.(dec.decode(frame.data), frame.stream);
          return;
        }
        case 'pty:exit': {
          const run = runs.get(frame.rid);
          if (run?.sid === frame.sid && !run.exited) {
            const s = session(frame.sid);
            disarmDeadline(run);
            const error = new Error(`ClosedHandleError: pty run ${frame.sid}/${frame.rid} exited`);
            rejectResizes(frame.sid, frame.rid, error);
            let failure: Error | undefined;
            try {
              const result = ptyRunResult(frame);
              s.cwd = frame.cwd;
              s.env = frame.env;
              run.resolve(result);
            } catch (caught) {
              failure = caught instanceof Error ? caught : new Error(String(caught));
              retireTrailing(s, frame.rid);
            }
            // A terminal's run stays the session's until the prompt drains it (even a failed line).
            if (run.tty && (failure === undefined || failure instanceof PtyRunError)) {
              run.exited = true;
            } else {
              runs.delete(frame.rid);
              if (s.activeRid === frame.rid) s.activeRid = null;
              run.stdinEnded = true;
              rejectStdin(run, error);
            }
            if (failure !== undefined) run.reject(failure);
          }
          return;
        }
        case 'pty:resize-ack': {
          const pending = resizes.get(frame.opId);
          if (!pending || pending.sid !== frame.sid || pending.rid !== frame.rid) return;
          resizes.delete(frame.opId);
          if (frame.ok) resolvePending(pending);
          else rejectPending(pending, new Error(frame.error));
          return;
        }
        case 'pty:session-resize-ack': {
          const pending = sessionResizes.get(frame.opId);
          if (!pending || pending.sid !== frame.sid) return;
          sessionResizes.delete(frame.opId);
          if (frame.ok) resolvePending(pending);
          else rejectPending(pending, new Error(frame.error));
          return;
        }
        case 'pty:stdin-ack': {
          const run = controlRun(frame.sid, frame.rid);
          const operation = run?.stdinInFlight;
          if (!run || !operation || operation.opId !== frame.opId) return;
          run.stdinQueue.shift();
          run.stdinInFlight = undefined;
          if (frame.ok) {
            resolvePending(operation);
            pumpStdin(run);
          } else {
            run.stdinEnded = true;
            const error = new Error(frame.error);
            rejectPending(operation, error);
            rejectStdin(run, error);
            sendDrain(run);
          }
          return;
        }
        case 'pty:drained': {
          const run = runs.get(frame.rid);
          if (run?.sid === frame.sid && run.drain?.sent) {
            finishDrain(run, frame.unread ?? new Uint8Array(0));
          }
          return;
        }
        case 'pty:close-ack': {
          const s = sessions.get(frame.sid);
          const pending = s?.close;
          if (!s || !pending || pending.opId !== frame.opId) return;
          s.close = undefined;
          const closed = new Error(`ClosedHandleError: pty session ${frame.sid} closed`);
          for (const run of [...runs.values()]) {
            if (run.sid === frame.sid && run.exited) finishDrain(run, closed);
          }
          if (frame.ok) {
            s.closed = true;
            s.activeRid = null;
            retireTrailing(s);
            s.cwd = '/';
            s.env = {};
            const error = new Error(`ClosedHandleError: pty session ${frame.sid} is closed`);
            for (const waiter of s.readyWaiters.splice(0)) rejectPending(waiter, error);
            resolvePending(pending);
          } else {
            const error = new Error(frame.error);
            fenceSession(s, error);
            rejectPending(pending, error);
          }
          return;
        }
        case 'pty:dev-server': {
          deps.onDevServer?.(frame);
          return;
        }
        case 'pty:preview': {
          deps.onPreview?.(frame);
          return;
        }
        case 'pty:dev-config-ready': {
          const pending = devConfigs.get(frame.id);
          if (!pending) return;
          devConfigs.delete(frame.id);
          if (frame.error) rejectPending(pending, new Error(frame.error));
          else resolvePending(pending);
          return;
        }
        case 'pty:complete-result': {
          const pending = completions.get(frame.opId);
          if (!pending || pending.sid !== frame.sid) return;
          completions.delete(frame.opId);
          disarmDeadline(pending);
          if (!frame.ok) pending.reject(new Error(frame.error));
          else if (
            frame.result !== null &&
            (frame.result.start > pending.cursor ||
              pending.cursor > frame.result.end ||
              frame.result.end > pending.len)
          ) {
            pending.reject(
              new PtyProtocolInvariantError(
                `completion range ${frame.result.start}..${frame.result.end} violates request ${pending.sid}/${frame.opId}: expected start <= cursor ${pending.cursor} <= end <= line length ${pending.len}`,
              ),
            );
          } else pending.resolve(frame.result);
          return;
        }
      }
    },
    disconnect(error = new Error('ClosedHandleError: owner died')): void {
      if (disconnected) return;
      disconnected = true;
      disconnectError = error;
      for (const [rid, run] of runs) {
        runs.delete(rid);
        disarmDeadline(run);
        const s = sessions.get(run.sid);
        if (s?.activeRid === rid) s.activeRid = null;
        rejectStdin(run, error);
        run.reject(error);
        run.drain?.reject(error);
      }
      for (const [opId, pending] of resizes) {
        resizes.delete(opId);
        rejectPending(pending, error);
      }
      for (const [opId, pending] of sessionResizes) {
        sessionResizes.delete(opId);
        rejectPending(pending, error);
      }
      for (const s of sessions.values()) {
        for (const waiter of s.readyWaiters.splice(0)) rejectPending(waiter, error);
        if (s.close) {
          rejectPending(s.close, error);
          s.close = undefined;
        }
        s.activeRid = null;
        s.closed = true;
        retireTrailing(s);
      }
      for (const [id, pending] of devConfigs) {
        devConfigs.delete(id);
        rejectPending(pending, error);
      }
      for (const [opId, pending] of completions) {
        completions.delete(opId);
        rejectPending(pending, error);
      }
    },
  };
}
