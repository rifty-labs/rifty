/** Owner-side session actors for the owner-resident shell (ADR-0146). */

import {
  type ProcessExit,
  type Shell,
  type ShellCompletionResult,
  TerminalLineDiscipline,
  type TerminalResizeSource,
  type TerminalSize,
} from '@riftydev/shell';
import type {
  OwnerPtyRunAdmission,
  OwnerToPageFrame,
  PageToOwnerFrame,
  PtyStream,
} from '../glue/pty-protocol.ts';

interface RunState {
  readonly rid: string;
  readonly admission: OwnerPtyRunAdmission;
  /** The run's terminal (ADR-0619): stdin queue, echo, ISIG, raw/cooked. */
  readonly stdin: TerminalLineDiscipline;
  readonly controller: AbortController;
  readonly terminal: MutableTerminalResizeSource;
  done?: Promise<void>;
  stdinEnded: boolean;
  seq: number;
}

class MutableTerminalResizeSource implements TerminalResizeSource {
  #size: TerminalSize;
  readonly #listeners = new Set<(size: TerminalSize) => void>();

  constructor(cols: number, rows: number) {
    this.#size = { cols, rows };
  }

  current(): TerminalSize {
    return this.#size;
  }

  subscribe(listener: (size: TerminalSize) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  resize(cols: number, rows: number): void {
    if (this.#size.cols === cols && this.#size.rows === rows) return;
    this.#size = { cols, rows };
    for (const listener of this.#listeners) listener(this.#size);
  }

  dispose(): void {
    this.#listeners.clear();
  }
}

/** Seed cwd/env for a session's Shell (restored persisted terminal state). */
export interface ShellSeed {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
}

export interface PtyServerDeps {
  /** Wired to the kernel fork-IPC channel by the bootstrap. */
  readonly send: (frame: OwnerToPageFrame) => void;
  /** Builds a session Shell (owner npm builtin + in-realm execBin), seeded with cwd/env. */
  readonly makeShell: (seed: ShellSeed | undefined, sid: string) => Shell;
  /**
   * Owner re-publishes dev-server state on a page request (ADR-0148 — co-resident
   * dev server runs inside the owner). Wired by
   * the bootstrap to the dev-server controller; the pty-server stays
   * dev-server-agnostic (it only forwards the request).
   */
  readonly onDevServerReq?: () => void;
  /** Owner re-publishes the multi-port preview registry on a page request (ADR-0155). */
  readonly onPreviewReq?: () => void;
  /** Current preset config for the next co-resident dev server. */
  readonly onDevConfig?: (config: {
    templateId: string;
    slug: string;
    setup: 'instant' | 'from-scratch';
  }) => void | Promise<void>;
  /** Make command files available for lookup by either launch or completion. */
  readonly prepareShell?: (signal: AbortSignal) => Promise<void>;
  /** Await owner-side state publication after command settlement, before `pty:exit`. */
  readonly beforeExit?: () => void | Promise<void>;
}

export interface PtyServer {
  handleFrame(frame: PageToOwnerFrame): void | Promise<void>;
  activeAdmission(ptySid: string): OwnerPtyRunAdmission | null;
  /** Fences new frames, then settles every owned session and shell. */
  close(): Promise<void>;
  /** Compatibility alias for callers that still use disposable vocabulary. */
  dispose(): Promise<void>;
}

const enc = new TextEncoder();

function validDimension(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function sendCompletionError(
  deps: PtyServerDeps,
  frame: { readonly sid: string; readonly opId: string },
  error: unknown,
): void {
  deps.send({
    type: 'pty:complete-result',
    sid: frame.sid,
    opId: frame.opId,
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}

class PtySessionActor {
  readonly #sid: string;
  readonly #shell: Shell;
  readonly #deps: PtyServerDeps;
  #dimensions: TerminalSize = { cols: 80, rows: 24 };
  #active: RunState | null = null;
  /** A TTY run that ended: its terminal takes input until the page's `pty:drain` (ADR-0619). */
  #ending: RunState | null = null;
  #state: 'open' | 'closing' | 'closed' = 'open';
  readonly #lifetime = new AbortController();
  #shutdownPromise: Promise<void> | undefined;

  constructor(sid: string, shell: Shell, deps: PtyServerDeps) {
    this.#sid = sid;
    this.#shell = shell;
    this.#deps = deps;
  }

  openError(): string | undefined {
    return this.#state === 'open'
      ? undefined
      : `ClosedHandleError: pty session ${this.#sid} is ${this.#state}`;
  }

  exec(frame: Extract<PageToOwnerFrame, { type: 'pty:exec' }>): Promise<void> {
    if (this.#state !== 'open') {
      this.#emitRejectedExit(frame, `pty session ${this.#sid} is ${this.#state}`);
      return Promise.resolve();
    }
    if (this.#active) {
      if (this.#active.rid === frame.rid) {
        throw new Error(`ProtocolError: duplicate active PTY run id ${this.#sid}/${frame.rid}`);
      }
      this.#emitRejectedExit(
        frame,
        `ProjectBusyError: pty session ${this.#sid} already running ${this.#active.rid}`,
      );
      return Promise.resolve();
    }
    if (!validDimension(frame.cols) || !validDimension(frame.rows)) {
      this.#emitRejectedExit(
        frame,
        'RangeError: terminal dimensions must be positive safe integers',
      );
      return Promise.resolve();
    }

    this.#ending?.stdin.abort(new Error(`ClosedHandleError: pty session ${this.#sid} ran on`));
    this.#ending = null;
    this.#dimensions = { cols: frame.cols, rows: frame.rows };
    // The run's terminal echoes past redirects and turns INTR into this run's abort.
    const stdin = new TerminalLineDiscipline(
      {
        echo: (text) => this.#emitChunk(run, text, 'stdout', false),
        interrupt: () => run.controller.abort(),
        refuse: (message) => this.#emitChunk(run, message, 'stderr'),
      },
      frame.typedAhead,
    );
    // A run whose fd 0 is no terminal reads its input as a pipe: unechoed, unprocessed.
    if (!frame.isTTY || frame.stdinIsTTY !== true) stdin.setRaw(true);
    const run: RunState = {
      rid: frame.rid,
      admission: Object.freeze({
        ptySid: this.#sid,
        ptyRid: frame.rid,
      }) as OwnerPtyRunAdmission,
      stdin,
      controller: new AbortController(),
      terminal: new MutableTerminalResizeSource(this.#dimensions.cols, this.#dimensions.rows),
      stdinEnded: false,
      seq: 0,
    };
    this.#active = run;
    // The actor owns admission: publish it only after the run is registered.
    // Defer execution one microtask so `run.done` also exists if a loopback
    // transport delivers stop/close re-entrantly from the admission callback.
    const done = Promise.resolve().then(() => this.#execute(run, frame));
    run.done = done;
    this.#deps.send({ type: 'pty:run-ready', sid: this.#sid, rid: frame.rid });
    return done;
  }

  activeAdmission(): OwnerPtyRunAdmission | null {
    return this.#state === 'open' ? (this.#active?.admission ?? null) : null;
  }

  resizeSession(frame: Extract<PageToOwnerFrame, { type: 'pty:session-resize' }>): void {
    let error: string | undefined;
    if (this.#state !== 'open') {
      error = `ClosedHandleError: pty session ${this.#sid} is ${this.#state}`;
    } else if (this.#active) {
      error = `ProjectBusyError: pty session ${this.#sid} already running ${this.#active.rid}`;
    } else if (!validDimension(frame.cols) || !validDimension(frame.rows)) {
      error = 'RangeError: terminal dimensions must be positive safe integers';
    } else {
      this.#dimensions = { cols: frame.cols, rows: frame.rows };
    }
    this.#deps.send(
      error === undefined
        ? {
            type: 'pty:session-resize-ack',
            sid: this.#sid,
            opId: frame.opId,
            ok: true,
          }
        : {
            type: 'pty:session-resize-ack',
            sid: this.#sid,
            opId: frame.opId,
            ok: false,
            error,
          },
    );
  }

  resize(frame: Extract<PageToOwnerFrame, { type: 'pty:resize' }>): void {
    const run = this.#run(frame.rid);
    if (!run) {
      this.#deps.send({
        type: 'pty:resize-ack',
        sid: this.#sid,
        rid: frame.rid,
        opId: frame.opId,
        ok: false,
        error: `StaleRunError: ${frame.rid} is not active in ${this.#sid}`,
      });
      return;
    }
    if (!validDimension(frame.cols) || !validDimension(frame.rows)) {
      this.#deps.send({
        type: 'pty:resize-ack',
        sid: this.#sid,
        rid: frame.rid,
        opId: frame.opId,
        ok: false,
        error: 'RangeError: terminal dimensions must be positive safe integers',
      });
      return;
    }
    try {
      run.terminal.resize(frame.cols, frame.rows);
      this.#dimensions = { cols: frame.cols, rows: frame.rows };
      this.#deps.send({
        type: 'pty:resize-ack',
        sid: this.#sid,
        rid: frame.rid,
        opId: frame.opId,
        ok: true,
      });
    } catch (error) {
      this.#deps.send({
        type: 'pty:resize-ack',
        sid: this.#sid,
        rid: frame.rid,
        opId: frame.opId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  stdin(frame: Extract<PageToOwnerFrame, { type: 'pty:stdin' }>): void {
    const run = this.#run(frame.rid) ?? this.#ended(frame.rid);
    if (
      !run ||
      run.stdinEnded ||
      !run.stdin.write(frame.data, (error) => this.#stdinAck(frame.rid, frame.opId, error?.message))
    ) {
      this.#stdinAck(frame.rid, frame.opId, `StdinClosedError: stdin is closed for ${frame.rid}`);
    }
  }

  endStdin(frame: Extract<PageToOwnerFrame, { type: 'pty:stdin-eof' }>): void {
    const run = this.#run(frame.rid) ?? this.#ended(frame.rid);
    if (!run) {
      this.#stdinAck(frame.rid, frame.opId, `StaleRunError: ${frame.rid} is not active`);
      return;
    }
    run.stdinEnded = true;
    run.stdin.end((error) => this.#stdinAck(frame.rid, frame.opId, error?.message));
  }

  signal(rid: string): void {
    this.#run(rid)?.controller.abort();
  }

  /** The prompt takes over: what the ended run's terminal holds, as its readline reads it. */
  drain(frame: Extract<PageToOwnerFrame, { type: 'pty:drain' }>): void {
    const run = this.#ended(frame.rid);
    if (run) this.#ending = null;
    const unread = run?.stdin.takeUnread() ?? new Uint8Array(0);
    run?.stdin.abort(new Error(`ClosedHandleError: pty run ${this.#sid}/${frame.rid} drained`));
    this.#deps.send({
      type: 'pty:drained',
      sid: this.#sid,
      rid: frame.rid,
      ...(unread.length === 0 ? {} : { unread }),
    });
  }

  async complete(frame: Extract<PageToOwnerFrame, { type: 'pty:complete' }>): Promise<void> {
    const unavailable = this.openError();
    if (unavailable !== undefined) {
      sendCompletionError(this.#deps, frame, unavailable);
      return;
    }
    const { signal } = this.#lifetime;
    let result: ShellCompletionResult | null;
    try {
      await this.#deps.prepareShell?.(signal);
      // closeSession already rejected this request on the page.
      if (signal.aborted) return;
      result = this.#shell.complete(frame.line, frame.cursor);
    } catch (error) {
      if (!signal.aborted) sendCompletionError(this.#deps, frame, error);
      return;
    }
    this.#deps.send({
      type: 'pty:complete-result',
      sid: this.#sid,
      opId: frame.opId,
      ok: true,
      result,
    });
  }

  close(opId: string): Promise<void> {
    return this.#shutdown().then(
      () => {
        this.#deps.send({ type: 'pty:close-ack', sid: this.#sid, opId, ok: true });
      },
      (error: unknown) => {
        this.#deps.send({
          type: 'pty:close-ack',
          sid: this.#sid,
          opId,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }

  shutdown(): Promise<void> {
    return this.#shutdown();
  }

  async #execute(
    run: RunState,
    frame: Extract<PageToOwnerFrame, { type: 'pty:exec' }>,
  ): Promise<void> {
    let code = 0;
    let exit: ProcessExit = { code: 0, signal: null };
    let error: string | undefined;
    try {
      // A hang-up during preparation interrupts the line; a Stop keeps preparation's failure.
      const interrupted =
        run.controller.signal.aborted ||
        (await this.#deps.prepareShell?.(run.controller.signal).then(
          () => false,
          (caught: unknown) =>
            this.#shutdownPromise === undefined ? Promise.reject(caught) : true,
        ));
      if (interrupted) {
        code = 130;
        exit = { code: null, signal: 'SIGINT' };
      } else {
        const size = run.terminal.current();
        const result = await this.#shell.run(frame.line, {
          onChunk: (chunk: string, stream: PtyStream) => this.#emitChunk(run, chunk, stream),
          signal: run.controller.signal,
          isTTY: frame.isTTY,
          cols: size.cols,
          rows: size.rows,
          stdin: run.stdin,
          ...(frame.isTTY && frame.stdinIsTTY === true ? { terminalInput: run.stdin } : {}),
          terminal: run.terminal,
          awaitAbortSettlement: true,
        });
        code = result.exitCode;
        exit = result.exit;
      }
    } catch (caught) {
      code = 1;
      exit = { code: 1, signal: null };
      error = caught instanceof Error ? caught.message : String(caught);
    }
    try {
      await this.#deps.beforeExit?.();
    } finally {
      if (this.#active === run) this.#active = null;
      // A terminal outlives its run: keys typed until the prompt takes over reach it (drain).
      if (frame.isTTY && frame.stdinIsTTY === true && this.#state === 'open') {
        this.#ending = run;
        run.stdin.outliveReader();
      } else {
        run.stdin.abort(
          new Error(`ClosedHandleError: pty run ${this.#sid}/${frame.rid} settled before delivery`),
        );
      }
      run.terminal.dispose();
    }
    this.#deps.send({
      type: 'pty:exit',
      sid: this.#sid,
      rid: frame.rid,
      code,
      exit,
      cwd: this.#shell.cwd,
      env: { ...this.#shell.envSnapshot() },
      ...(error === undefined ? {} : { error }),
    });
  }

  #run(rid: string): RunState | undefined {
    return this.#state === 'open' && this.#active?.rid === rid ? this.#active : undefined;
  }

  #ended(rid: string): RunState | undefined {
    return this.#state === 'open' && this.#ending?.rid === rid ? this.#ending : undefined;
  }

  /** `note`: program output the discipline has not echoed itself (its column). */
  #emitChunk(run: RunState, chunk: string, stream: PtyStream, note = true): void {
    if (note) run.stdin.noteOutput(chunk);
    this.#deps.send({
      type: 'pty:chunk',
      sid: this.#sid,
      rid: run.rid,
      stream,
      seq: run.seq++,
      data: enc.encode(chunk),
    });
  }

  #emitRejectedExit(frame: Extract<PageToOwnerFrame, { type: 'pty:exec' }>, error: string): void {
    this.#deps.send({
      type: 'pty:exit',
      sid: this.#sid,
      rid: frame.rid,
      code: 1,
      exit: { code: 1, signal: null },
      cwd: this.#shell.cwd,
      env: { ...this.#shell.envSnapshot() },
      error,
    });
  }

  #stdinAck(rid: string, opId: string, error?: string): void {
    this.#deps.send(
      error === undefined
        ? { type: 'pty:stdin-ack', sid: this.#sid, rid, opId, ok: true }
        : { type: 'pty:stdin-ack', sid: this.#sid, rid, opId, ok: false, error },
    );
  }

  #shutdown(): Promise<void> {
    if (this.#shutdownPromise) return this.#shutdownPromise;
    this.#state = 'closing';
    this.#lifetime.abort();
    const run = this.#active;
    run?.controller.abort();
    this.#ending?.stdin.abort(new Error(`ClosedHandleError: pty session ${this.#sid} hung up`));
    this.#ending = null;
    this.#shutdownPromise = (async () => {
      const failures: unknown[] = [];
      try {
        // Hang-up: reads end (EOF) before the wait, so a builtin blocked on input settles.
        run?.stdin.abort(new Error(`ClosedHandleError: pty session ${this.#sid} hung up`));
      } catch (error) {
        failures.push(error); // a queued input's ack failed (transport): still wait + dispose
      }
      try {
        await run?.done;
      } catch (error) {
        failures.push(error);
      }
      try {
        await this.#shell.dispose();
      } catch (error) {
        failures.push(error);
      }
      this.#state = 'closed';
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(failures, `pty session ${this.#sid} shutdown failed`);
      }
    })();
    return this.#shutdownPromise;
  }
}

export function createPtyServer(deps: PtyServerDeps): PtyServer {
  const sessions = new Map<string, PtySessionActor>();
  let state: 'open' | 'closing' | 'closed' = 'open';
  let closePromise: Promise<void> | undefined;

  function closedError(): string {
    return `ClosedHandleError: pty server is ${state}`;
  }

  function rejectClosedFrame(frame: PageToOwnerFrame): void {
    const error = closedError();
    switch (frame.type) {
      case 'pty:open':
        deps.send({ type: 'pty:ready', sid: frame.sid, error });
        return;
      case 'pty:exec':
        deps.send({
          type: 'pty:exit',
          sid: frame.sid,
          rid: frame.rid,
          code: 1,
          exit: { code: 1, signal: null },
          cwd: '/',
          env: {},
          error,
        });
        return;
      case 'pty:stdin':
      case 'pty:stdin-eof':
        deps.send({
          type: 'pty:stdin-ack',
          sid: frame.sid,
          rid: frame.rid,
          opId: frame.opId,
          ok: false,
          error,
        });
        return;
      case 'pty:drain':
        deps.send({ type: 'pty:drained', sid: frame.sid, rid: frame.rid });
        return;
      case 'pty:signal':
      case 'pty:dev-server-req':
      case 'pty:preview-req':
        return;
      case 'pty:resize':
        deps.send({
          type: 'pty:resize-ack',
          sid: frame.sid,
          rid: frame.rid,
          opId: frame.opId,
          ok: false,
          error,
        });
        return;
      case 'pty:session-resize':
        deps.send({
          type: 'pty:session-resize-ack',
          sid: frame.sid,
          opId: frame.opId,
          ok: false,
          error,
        });
        return;
      case 'pty:close':
        deps.send({
          type: 'pty:close-ack',
          sid: frame.sid,
          opId: frame.opId,
          ok: false,
          error,
        });
        return;
      case 'pty:complete':
        sendCompletionError(deps, frame, error);
        return;
      case 'pty:dev-config':
        deps.send({ type: 'pty:dev-config-ready', id: frame.id, error });
        return;
    }
  }

  function missingRunAck(
    frame:
      | Extract<PageToOwnerFrame, { type: 'pty:resize' }>
      | Extract<PageToOwnerFrame, { type: 'pty:stdin' }>
      | Extract<PageToOwnerFrame, { type: 'pty:stdin-eof' }>,
  ): void {
    const error = `StaleRunError: no open pty session ${frame.sid}`;
    if (frame.type === 'pty:resize') {
      deps.send({
        type: 'pty:resize-ack',
        sid: frame.sid,
        rid: frame.rid,
        opId: frame.opId,
        ok: false,
        error,
      });
    } else {
      deps.send({
        type: 'pty:stdin-ack',
        sid: frame.sid,
        rid: frame.rid,
        opId: frame.opId,
        ok: false,
        error,
      });
    }
  }

  function handleFrame(frame: PageToOwnerFrame): void | Promise<void> {
    if (state !== 'open') {
      rejectClosedFrame(frame);
      return;
    }
    switch (frame.type) {
      case 'pty:open': {
        const existing = sessions.get(frame.sid);
        if (existing) {
          const error = existing.openError();
          deps.send(
            error === undefined
              ? { type: 'pty:ready', sid: frame.sid }
              : { type: 'pty:ready', sid: frame.sid, error },
          );
          return;
        }
        sessions.set(
          frame.sid,
          new PtySessionActor(
            frame.sid,
            deps.makeShell({ cwd: frame.cwd, env: frame.env }, frame.sid),
            deps,
          ),
        );
        deps.send({ type: 'pty:ready', sid: frame.sid });
        return;
      }
      case 'pty:exec': {
        const actor = sessions.get(frame.sid);
        if (actor) return actor.exec(frame);
        deps.send({
          type: 'pty:exit',
          sid: frame.sid,
          rid: frame.rid,
          code: 1,
          exit: { code: 1, signal: null },
          cwd: '/',
          env: {},
          error: `pty:exec for unknown session ${frame.sid} — no pty:open (protocol-order violation)`,
        });
        return Promise.resolve();
      }
      case 'pty:stdin': {
        const actor = sessions.get(frame.sid);
        if (actor) actor.stdin(frame);
        else missingRunAck(frame);
        return;
      }
      case 'pty:stdin-eof': {
        const actor = sessions.get(frame.sid);
        if (actor) actor.endStdin(frame);
        else missingRunAck(frame);
        return;
      }
      case 'pty:drain': {
        const actor = sessions.get(frame.sid);
        if (actor) actor.drain(frame);
        else deps.send({ type: 'pty:drained', sid: frame.sid, rid: frame.rid });
        return;
      }
      case 'pty:signal': {
        sessions.get(frame.sid)?.signal(frame.rid);
        return;
      }
      case 'pty:resize': {
        const actor = sessions.get(frame.sid);
        if (actor) actor.resize(frame);
        else missingRunAck(frame);
        return;
      }
      case 'pty:session-resize': {
        const actor = sessions.get(frame.sid);
        if (actor) actor.resizeSession(frame);
        else {
          deps.send({
            type: 'pty:session-resize-ack',
            sid: frame.sid,
            opId: frame.opId,
            ok: false,
            error: `ClosedHandleError: no open pty session ${frame.sid}`,
          });
        }
        return;
      }
      case 'pty:close': {
        const actor = sessions.get(frame.sid);
        if (!actor) {
          deps.send({ type: 'pty:close-ack', sid: frame.sid, opId: frame.opId, ok: true });
          return Promise.resolve();
        }
        return actor.close(frame.opId).finally(() => {
          if (sessions.get(frame.sid) === actor) sessions.delete(frame.sid);
        });
      }
      case 'pty:complete': {
        const actor = sessions.get(frame.sid);
        if (actor) return actor.complete(frame);
        sendCompletionError(deps, frame, `ClosedHandleError: no open pty session ${frame.sid}`);
        return Promise.resolve();
      }
      case 'pty:dev-server-req': {
        deps.onDevServerReq?.();
        return;
      }
      case 'pty:preview-req': {
        deps.onPreviewReq?.();
        return;
      }
      case 'pty:dev-config': {
        return Promise.resolve(
          // TODO(backlog: playground/pty-dev-config-sync-throw-escapes-error-ack)
          deps.onDevConfig?.({
            templateId: frame.templateId,
            slug: frame.slug,
            setup: frame.setup,
          }),
        ).then(
          () => deps.send({ type: 'pty:dev-config-ready', id: frame.id }),
          (err: unknown) =>
            deps.send({
              type: 'pty:dev-config-ready',
              id: frame.id,
              error: err instanceof Error ? err.message : String(err),
            }),
        );
      }
    }
  }

  function close(): Promise<void> {
    if (closePromise) return closePromise;
    state = 'closing';
    const actors = [...sessions.entries()].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const shutdowns = actors.map(([, actor]) => actor.shutdown());
    closePromise = Promise.allSettled(shutdowns).then((results) => {
      sessions.clear();
      state = 'closed';
      const failures: Error[] = [];
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        const sid = actors[index]?.[0];
        if (result?.status !== 'rejected' || sid === undefined) continue;
        const message =
          result.reason instanceof Error ? result.reason.message : String(result.reason);
        failures.push(new Error(`pty session ${sid}: ${message}`, { cause: result.reason }));
      }
      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          `PtyServer close failed for ${failures.length} session(s)`,
        );
      }
    });
    return closePromise;
  }

  return {
    handleFrame,
    activeAdmission(ptySid): OwnerPtyRunAdmission | null {
      return state === 'open' ? (sessions.get(ptySid)?.activeAdmission() ?? null) : null;
    },
    close,
    dispose(): Promise<void> {
      return close();
    },
  };
}
