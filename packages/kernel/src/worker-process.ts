/**
 * The process manager's kernel Workers: one Worker realm as a process of the table. Its handle,
 * output drain, terminal cut and control port need SharedArrayBuffer, so this module comes with
 * `setKernelWorkerUrl` (`kernel-worker.ts`) and not with `ProcessManager`.
 */

import type { Readable, SignalName, Writable } from '@riftydev/io';
import { retireEventEmitterListeners } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { createChildOutput } from './child-output.ts';
import { EventEmitter } from './internal/event-emitter.ts';
import { type IpcFrame, decodeIpcFrame, ttyDimension } from './process-control-frame.ts';
import type {
  ProcessListeningControl,
  TtyModeListener,
  WorkerProcessHandle,
} from './process-handle.ts';
import {
  type ProcessRecord,
  type WorkerProcessLaunch,
  type WorkerProcessTable,
  fenceWorker,
  throwCollectedErrors,
} from './process-record.ts';
import { releaseIfRealmExiting } from './shared-globals.ts';
import type { spawnWithWorkerInput } from './spawn-worker.ts';
import { bindPortAsWritable } from './worker-stdin-writer.ts';
import type { WorkerInputSource } from './worker-stdin.ts';
import {
  type WorkerOutputTargets,
  type WorkerStdioOutputReceiver,
  abandonWorkerOutput,
  bindWorkerStdioOutputReceiver,
  cutWorkerOutput,
  isWorkerOutputChildSealed,
  markWorkerGuestDead,
  releaseWorkerOutputWriter,
} from './worker-stdio-drain.ts';

type SpawnWorkerRealm = typeof spawnWithWorkerInput;

type WorkerTerminalOutcome =
  | {
      readonly kind: 'exit';
      readonly code: number;
      readonly cause: 'natural' | 'failure';
      readonly error?: Error;
    }
  | { readonly kind: 'signal'; readonly signal: string }
  | { readonly kind: 'peererror'; readonly error: Error };

/**
 * How long an ordered kill waits for its federated descendants' settlement
 * proof before cutting the owner anyway. Generous next to the message
 * round-trips the proof needs, short enough that Ctrl-C stays a kill.
 */
export const DESCENDANT_SETTLEMENT_DEADLINE_MS = 1_000;

const STDERR_ENCODER = new TextEncoder();
const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);

export function startWorkerProcess(
  manager: WorkerProcessTable,
  launch: WorkerProcessLaunch,
  spawn: SpawnWorkerRealm,
): WorkerProcessHandle {
  const { command, spec, pid, ppid, federation, published, inherited } = launch;
  let spawnResult: ReturnType<SpawnWorkerRealm>;
  try {
    spawnResult = spawn(
      spec,
      {
        pid,
        ppid,
        // Only a guest that created its own child can exit on its close and
        // drop the notice. A sync caller's creator hosts its child (ADR-0548).
        directGuestChild: published && federation !== null && !inherited,
      },
      inherited?.context,
      () => !record.terminationRequested,
    );
  } catch (error) {
    federation?.abort();
    throw error;
  }

  const abortController = new AbortController();
  const ports = spawnResult.ports;
  // ADR-0548: an ending realm's own termination retires its nested Workers.
  // Correction 2026-12-09: so does the end of the process it is exiting with; an exit called off
  // calls this again, which terminates unless an ancestor kill ended the realm meanwhile.
  const endWorker = (interrupted?: () => void): void => {
    if (manager.realmEnding()) spawnResult.release();
    else if (!releaseIfRealmExiting(spawnResult.release, () => endWorker(interrupted))) {
      spawnResult.terminate();
      interrupted?.();
    }
  };

  const record: ProcessRecord = {
    pid,
    ppid,
    treeParentPid: launch.treeParentPid,
    published,
    upstreamAuthority: federation !== null,
    physicalRoute: spawnResult.callerContext,
    remoteListening: false,
    command,
    hostOwned: launch.hostOwned,
    cwd: spec.cwd,
    exitCode: null,
    signalCode: null,
    parentToChild: new EventEmitter(),
    handle: null,
    abortController,
    terminationRequested: false,
    terminate: () => false,
    fail: () => false,
    peerFail: () => false,
  };

  class WorkerHandle extends EventEmitter implements WorkerProcessHandle {
    readonly kind = 'worker' as const;
    readonly pid = pid;
    readonly ppid = ppid;
    readonly command = command;
    exitCode: number | null = null;
    signalCode: string | null = null;
    readonly ports = ports;

    /** Output is read in the async context of the spawn. */
    readonly #push = bindFrame((to: Readable, bytes: Uint8Array | null) => to.push(bytes));
    #stdoutReadable: Readable;
    #stderrReadable: Readable;
    #stdinWritable: Writable | null = null;
    #outputReceiver: WorkerStdioOutputReceiver;

    // User IPC disconnect is logical: TTY/process controls keep using this
    // port until the worker exits (ADR-0225/0230).
    #ipcStarted = false;
    #ipcDisconnected = false;
    #controlClosed = false;
    #outputDrained = false;
    #outputProjected = false;
    #terminalOutcome: WorkerTerminalOutcome | null = null;
    #terminalFinishing = false;
    #terminalScheduled = false;
    #terminalAbandoned = false;
    #cut: 'open' | 'started' | { deadline: ReturnType<typeof setTimeout> } = 'open';
    #stopRequested = false;
    readonly #terminalDiagnostics: Uint8Array[] = [];

    constructor() {
      super();
      this.#stdoutReadable = createChildOutput();
      this.#stderrReadable = createChildOutput();
      const project = (stream: 'stdout' | 'stderr', bytes: Uint8Array) => {
        this.#outputProjected = true;
        if (inherited) inherited.project(stream, bytes);
        else this.#push(stream === 'stdout' ? this.#stdoutReadable : this.#stderrReadable, bytes);
      };
      this.#outputReceiver = bindWorkerStdioOutputReceiver(
        { stdout: ports.stdout, stderr: ports.stderr },
        spawnResult.spec.outputState,
        {
          onChunk: project,
          onDrained: () => {
            this.#outputDrained = true;
            this._finishTerminalIfDrained();
          },
          onProtocolError: (error) => this._failStdioProtocol(error),
        },
      );
      record.stdio = {
        context: spawnResult.callerContext,
        entry: spec.entry,
        receiver: this.#outputReceiver,
        revokeInheritedInput: spawnResult.revokeInheritedInput,
        project,
      };
    }

    get cwd(): string {
      return record.cwd;
    }
    setCwd(next: string): void {
      record.cwd = next;
    }
    stdout(): Readable {
      return this.#stdoutReadable;
    }
    stderr(): Readable {
      return this.#stderrReadable;
    }
    stdin(): Writable {
      if (inherited) throw new Error('inherited stdin belongs to the caller');
      if (!this.#stdinWritable)
        this.#stdinWritable = bindPortAsWritable(ports.stdin, spawnResult.stdinWriter);
      return this.#stdinWritable;
    }
    attachStdin(source: WorkerInputSource, fail: (error: unknown) => void): () => void {
      const input = inherited ? undefined : spawnResult.stdinWriter;
      if (!input) throw new Error('stdin source needs a physical pull input');
      return input.attach(source, fail);
    }
    /**
     * Internal: start the parent-side IPC port and bind the `onmessage` dispatcher
     * (`'message'`, `'disconnect'`, process controls). Called once at construction.
     */
    _startIpc(): void {
      if (this.#ipcStarted) return;
      this.#ipcStarted = true;
      ports.ipc.onmessage = (ev: MessageEvent) => {
        let frame: IpcFrame;
        try {
          frame = decodeIpcFrame(ev.data);
        } catch (error) {
          this._failStdioProtocol(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        if (frame.kind === 'control:stdio-order') {
          this.#outputReceiver.acceptOrderFrame(frame);
        } else if (frame.kind === 'control:sealed') {
          this.#outputReceiver.acceptControlSeal(frame);
        } else if (frame.kind === 'ipc:message') {
          if (this.#ipcDisconnected) return;
          this.emit('message', frame.payload);
        } else if (frame.kind === 'ipc:error') {
          this.emit('ipc:error', frame.payload);
        } else if (frame.kind === 'ipc:disconnect') {
          this._disconnectIpc();
        } else if (frame.kind === 'control:listening') {
          const control = {
            pid: record.pid,
            ports: [...frame.ports],
            ...(frame.previewScope
              ? {
                  previewScope: frame.previewScope,
                }
              : {}),
          };
          this.emit('control:listening', control);
          try {
            federation?.listening(control);
          } catch {
            manager.failRecord(record, 1);
          }
        } else if (frame.kind === 'control:tty-mode') {
          this.emit('control:tty-mode', frame.raw, frame.pid);
        } else if (frame.kind === 'control:peer-closing') {
          this._peerClose(new Error(`Worker peer for PID ${String(pid)} closed unexpectedly`));
        } else if (frame.kind === 'control:caught-signals') {
          // In order with the output and messages by which a sender learns the process is ready.
          record.caughtSignals = frame.mask;
          federation?.caughtSignals(frame.mask);
        } else if (frame.kind === 'control:self-signal') {
          manager.killRecordTree(record, frame.signal);
        } else if (frame.kind === 'control:self-exit') {
          this._transition({ kind: 'exit', code: frame.code, cause: 'natural' });
        } else {
          manager.failRecord(record, 1);
        }
      };
      ports.ipc.onmessageerror = () => {
        this._failStdioProtocol(
          new Error('Worker process-control port failed to deserialize a frame'),
        );
      };
      ports.ipc.start();
    }
    /** Internal: close user IPC without destroying the control transport. */
    _disconnectIpc(): void {
      if (this.#ipcDisconnected) return;
      this.#ipcDisconnected = true;
      this.emit('disconnect');
    }
    /** Internal: close the physical control transport after process exit. */
    _closeControl(): void {
      if (this.#controlClosed) return;
      this.#controlClosed = true;
      try {
        ports.ipc.close();
      } catch {
        /* peer may have closed already */
      }
      this._disconnectIpc();
    }
    /** Internal: push EOF on the read-side streams; called once on exit. */
    _signalEof(): void {
      this.#push(this.#stdoutReadable, null);
      this.#push(this.#stderrReadable, null);
      if (this.#stdinWritable && !this.#stdinWritable._writableState.ending) {
        this.#stdinWritable.end();
      }
    }
    _closeOutputPorts(): void {
      for (const port of [ports.stdout, ports.stderr]) {
        try {
          port.close();
        } catch {
          /* peer may have closed already */
        }
      }
    }
    send(message: unknown, transfer: readonly Transferable[] = []): boolean {
      // Node's `subprocess.send` returns `false` once the channel is closed.
      if (this.#ipcDisconnected || this.exitCode !== null || this.signalCode !== null) {
        return false;
      }
      // HTML: postMessage throws only while cloning (DataCloneError, a guest getter); a closed
      // peer drops the message. The throw is the caller's, the port stays open (Node).
      ports.ipc.postMessage({ kind: 'ipc:message', payload: message } satisfies IpcFrame, [
        ...transfer,
      ]);
      return true;
    }
    #gone(): boolean {
      return this.#controlClosed || this.exitCode !== null || this.signalCode !== null;
    }
    resize(cols: number, rows: number): boolean {
      if (this.#gone()) return false;
      // Kernel-built frames clone; a closed peer drops them (HTML), so no throw to handle.
      ports.ipc.postMessage({
        kind: 'ipc:tty-resize',
        cols: ttyDimension(cols, 'cols'),
        rows: ttyDimension(rows, 'rows'),
      } satisfies IpcFrame);
      if (record.stdio) {
        record.stdio.size = [cols, rows];
        record.stdio.child?.resize(cols, rows);
      }
      return true;
    }
    controlKill(targetPid: number, signal: string, cascade: boolean): boolean {
      if (this.#gone()) return false;
      const frame: IpcFrame = { kind: 'control:kill-tree', pid: targetPid, signal, cascade };
      ports.ipc.postMessage(frame);
      return true;
    }
    controlSignal(targetPid: number, signal: SignalName, dying?: true): boolean {
      if (this.#gone()) return false;
      if (dying && targetPid === pid) markWorkerGuestDead(spawnResult.spec.outputState);
      const frame = { kind: 'control:signal', signal, pid: targetPid, ...(dying && { dying }) };
      ports.ipc.postMessage(frame satisfies IpcFrame);
      return true;
    }
    _catchSignal(signal: SignalName): boolean {
      if (this.#controlClosed) return false;
      ports.ipc.postMessage({ kind: 'control:signal', signal } satisfies IpcFrame);
      return true;
    }
    onListeningControl(listener: (control: ProcessListeningControl) => void): () => void {
      this.on('control:listening', listener as (...args: unknown[]) => void);
      return () => this.off('control:listening', listener as (...args: unknown[]) => void);
    }
    onTtyMode(listener: TtyModeListener): () => void {
      this.on('control:tty-mode', listener as (...args: unknown[]) => void);
      return () => this.off('control:tty-mode', listener as (...args: unknown[]) => void);
    }
    disconnect(): void {
      if (this.#ipcDisconnected) return;
      ports.ipc.postMessage({ kind: 'ipc:disconnect' } satisfies IpcFrame);
      this._disconnectIpc();
    }
    kill(signal = 'SIGTERM'): boolean {
      return manager.killRecordTree(record, signal);
    }
    signal(signal: SignalName): boolean {
      return manager.signals.one(record, signal);
    }
    signalTree(signal: SignalName): boolean {
      return manager.signals.tree(record, signal);
    }
    _terminate(signal: string, afterDescendants?: Promise<void>): boolean {
      const outcome = { kind: 'signal', signal } satisfies WorkerTerminalOutcome;
      if (!this._acceptOutcome(outcome)) return false;
      if (signal === 'SIGKILL') {
        this._killPendingCut();
        this._startOutputCut();
      } else if (afterDescendants === undefined) {
        this._startOutputCut();
      } else {
        // Proof travels through this realm. If it stops reading, the existing deadline
        // releases the cut. A sealed peer end can release it first.
        const deadline = setTimeout(() => {
          if (typeof this.#cut !== 'object') return;
          this._queueTerminalDiagnostic(
            `Worker PID ${String(pid)} did not report descendant settlement within ` +
              `${String(DESCENDANT_SETTLEMENT_DEADLINE_MS)}ms; terminating it physically\n`,
          );
          this._startOutputCut('descendants');
        }, DESCENDANT_SETTLEMENT_DEADLINE_MS);
        (deadline as unknown as { unref?: () => void }).unref?.();
        this.#cut = { deadline };
        void afterDescendants.then(() => this._startOutputCut('descendants'));
      }
      return true;
    }
    _fail(code: number): boolean {
      return this._transition({ kind: 'exit', code, cause: 'failure' });
    }
    _sealedExit(code: number): void {
      if (
        !this._transition({ kind: 'exit', code, cause: 'natural' }) &&
        this.#terminalOutcome !== null
      ) {
        this._startOutputCut('peer-close');
      }
    }
    _peerFail(error: Error): boolean {
      const outcome = { kind: 'peererror', error } satisfies WorkerTerminalOutcome;
      if (!this._acceptOutcome(outcome)) {
        if (manager.isLive(record)) {
          try {
            if (!isWorkerOutputChildSealed(spawnResult.spec.outputState)) {
              this._abandonTerminal();
            }
          } catch (failure) {
            this._failStdioProtocol(
              failure instanceof Error ? failure : new Error(String(failure)),
            );
          }
        }
        return false;
      }
      this._abandonTerminal();
      return true;
    }
    _peerClose(error: Error): boolean {
      let outputSealedByChild: boolean;
      try {
        outputSealedByChild = isWorkerOutputChildSealed(spawnResult.spec.outputState);
      } catch (failure) {
        this._failStdioProtocol(failure instanceof Error ? failure : new Error(String(failure)));
        return true;
      }
      if (!outputSealedByChild) {
        if (this.#terminalOutcome === null) return this._peerFail(error);
        this._startOutputCut('peer-close');
        this._interruptWriter();
        return true;
      }
      if (this.#terminalOutcome !== null) {
        this._startOutputCut('peer-close');
        return true;
      }
      return this._transition({ kind: 'peererror', error });
    }
    _failStdioProtocol(error: Error): void {
      // A synchronous interruption and its cut waiter can both observe the same failure.
      if (!manager.isLive(record) || this.#terminalFinishing || this.#terminalAbandoned) return;
      this._queueTerminalDiagnostic(`${error.message}\n`);
      const current = this.#terminalOutcome;
      if (current?.kind === 'signal' || current?.kind === 'peererror') {
        this._abandonTerminal(true);
        return;
      }
      const failure: WorkerTerminalOutcome = {
        kind: 'exit',
        code: 1,
        cause: 'failure',
        error,
      };
      fenceWorker(record);
      this.#terminalOutcome = failure;
      this._abandonTerminal(true);
    }
    _transition(outcome: WorkerTerminalOutcome): boolean {
      if (!this._acceptOutcome(outcome)) return false;
      this._startOutputCut();
      return true;
    }
    _acceptOutcome(outcome: WorkerTerminalOutcome): boolean {
      if (!manager.isLive(record) || this.#terminalFinishing) return false;
      if (this.#terminalOutcome !== null) return false;
      fenceWorker(record);
      // Dead of that signal already, whatever its program does while its descendants end.
      const signal = outcome.kind === 'peererror' ? undefined : record.dyingOf;
      this.#terminalOutcome = signal ? { kind: 'signal', signal } : outcome;
      return true;
    }
    _workerError(message: string, invalidOutput?: { readonly report: string }): void {
      if (!manager.isLive(record) || this.#terminalFinishing) return;
      // Later frames observe the same broken state. An independent global error still counts.
      const report = invalidOutput && this.#terminalAbandoned ? invalidOutput.report : message;
      if (!report) return;
      this._queueTerminalDiagnostic(report);
      // A finish already scheduled after drain also picks up later reports.
      if (this.#terminalAbandoned) return;
      // The parent sees the error only when no guest canceled it, so the process ends here (Node
      // runs nothing after its report). It is a report from a running realm, not its death: cut,
      // sealed or not, after an accepted end too, so output committed before it arrives. A writer
      // that died mid-write needs a physical stop or owner teardown.
      this._acceptOutcome({
        kind: 'exit',
        code: 1,
        cause: 'failure',
        error: new Error(message.trimEnd() || 'Worker terminated by an uncaught error'),
      });
      // The spawn boundary already attached the invalid-state diagnostic to this report.
      if (invalidOutput) this._abandonTerminal(true);
      else this._startOutputCut();
    }
    _killPendingCut(): boolean {
      if (this.#stopRequested || this.#outputDrained || this.#terminalAbandoned) return false;
      if (!manager.isLive(record) || this.#terminalFinishing) return false;
      // A routed request can arrive during the descendant barrier. Only the physical owner
      // admits the stop. Execute it once, after admission to the output cut closes.
      this.#stopRequested = true;
      if (this.#cut === 'started') this._stopWriter();
      return true;
    }
    _stopWriter(): void {
      // ADR-0548 release leaves the writer alive. Only a physical stop (including call-off)
      // interrupts the admission; a released writer can still finish its write.
      endWorker(() => this._interruptWriter());
    }
    _interruptWriter(): void {
      if (this.#outputDrained || this.#terminalAbandoned || this.#terminalFinishing) return;
      try {
        releaseWorkerOutputWriter(spawnResult.spec.outputState);
      } catch (error) {
        this._failStdioProtocol(error instanceof Error ? error : new Error(String(error)));
      }
    }
    _endSettlementWait(): void {
      if (typeof this.#cut === 'object') clearTimeout(this.#cut.deadline);
      this.#cut = 'started';
    }
    _startOutputCut(release?: 'descendants' | 'peer-close'): void {
      if (this.#cut === 'started' || this.#terminalAbandoned) return;
      // Neither a self-exit nor a global error proves that descendant callbacks finished.
      if (typeof this.#cut === 'object' && !release) return;
      this._endSettlementWait();
      let cut: ReturnType<typeof cutWorkerOutput>;
      try {
        cut = cutWorkerOutput(spawnResult.spec.outputState);
      } catch (error) {
        this._failStdioProtocol(error instanceof Error ? error : new Error(String(error)));
        return;
      } finally {
        if (this.#stopRequested) this._stopWriter();
      }
      if (!(cut instanceof Promise)) {
        this._applyOutputTargets(cut);
        return;
      }
      void cut.then(
        (targets) => {
          this._applyOutputTargets(targets);
        },
        (error: unknown) => {
          const failure = error instanceof Error ? error : new Error(String(error));
          this._failStdioProtocol(failure);
        },
      );
    }
    _applyOutputTargets(targets: WorkerOutputTargets): void {
      if (!manager.isLive(record) || this.#terminalFinishing || this.#terminalAbandoned) {
        return;
      }
      this.#outputReceiver.cut(targets);
    }
    _abandonTerminal(protocolReported = false): void {
      if (!manager.isLive(record) || this.#terminalFinishing || this.#terminalAbandoned) {
        return;
      }
      this._endSettlementWait();
      this.#terminalAbandoned = true;
      this.#outputReceiver.abandon();
      try {
        abandonWorkerOutput(spawnResult.spec.outputState);
      } catch (error) {
        if (!protocolReported)
          this._queueTerminalDiagnostic(
            `${error instanceof Error ? error.message : String(error)}\n`,
          );
      }
      this._scheduleTerminalFinish();
    }
    _queueTerminalDiagnostic(message: string): void {
      this.#terminalDiagnostics.push(STDERR_ENCODER.encode(message));
    }
    _finishTerminalIfDrained(): void {
      const outcome = this.#terminalOutcome;
      if (this.#terminalAbandoned || outcome === null || !this.#outputDrained) {
        return;
      }
      // Worker.terminate() subscribes to 'exit' after kill() returns (#759).
      if (
        !this.#stopRequested &&
        !this.#outputProjected &&
        this.#terminalDiagnostics.length === 0
      ) {
        this._finishTerminal(outcome);
        return;
      }
      this._scheduleTerminalFinish();
    }
    _scheduleTerminalFinish(): void {
      if (this.#terminalScheduled || this.#terminalFinishing) return;
      this.#terminalScheduled = true;
      // Both Readables have now had their flow turn. Give diagnostics their own flow
      // before EOF, including any new report triggered by a data listener.
      const finish = (): void => {
        const outcome = this.#terminalOutcome;
        if (!outcome || !manager.isLive(record) || this.#terminalFinishing) return;
        if (this.#terminalDiagnostics.length) {
          for (const diagnostic of this.#terminalDiagnostics.splice(0)) {
            if (inherited) inherited.project('stderr', diagnostic);
            else this.#push(this.#stderrReadable, diagnostic);
          }
          queueMicrotask(finish);
          return;
        }
        this._finishTerminal(outcome);
      };
      HOST_SET_TIMEOUT(finish, 0);
    }
    _finishTerminal(outcome: WorkerTerminalOutcome): void {
      if (!manager.isLive(record) || this.#terminalOutcome !== outcome || this.#terminalFinishing) {
        return;
      }
      // This local child still writes into our Readables even after a forced cut.
      const writer = record.stdio?.child;
      if (writer) {
        this.#terminalScheduled = true;
        writer.once('close', () => {
          this.#terminalScheduled = false;
          this._scheduleTerminalFinish();
        });
        writer.kill(this.#stopRequested || this.#terminalAbandoned ? 'SIGKILL' : 'SIGTERM');
        return;
      }
      this.#terminalFinishing = true;
      const errors: unknown[] = [];
      const attempt = (operation: () => unknown): void => {
        try {
          operation();
        } catch (error) {
          errors.push(error);
        }
      };
      if (outcome.kind === 'exit' && outcome.cause === 'failure') {
        attempt(() => manager.terminateDescendants(pid, 'SIGTERM'));
      }
      attempt(() => abortController.abort());
      attempt(endWorker);
      const reason =
        outcome.kind === 'peererror'
          ? outcome.error
          : outcome.kind === 'exit' && outcome.error !== undefined
            ? outcome.error
            : new Error(
                `Worker owner PID ${String(pid)} ${
                  outcome.kind === 'signal'
                    ? 'terminated'
                    : outcome.cause === 'failure'
                      ? 'failed'
                      : 'exited'
                }`,
              );
      attempt(() => manager.retireOwnerDescendants(record, reason));
      attempt(() => this._closeOutputPorts());
      attempt(() => this._signalEof());
      attempt(() => this._closeControl());
      if (outcome.kind === 'peererror') {
        attempt(() => this.emit('peererror', outcome.error));
        this._retireAndScheduleTerminalClose(
          null,
          null,
          () => federation?.peerDeath(outcome.error),
          errors,
        );
        return;
      }
      if (outcome.kind === 'signal') {
        this.signalCode = outcome.signal;
        this.exitCode = null;
        attempt(() => this.emit('exit', null, outcome.signal));
        this._retireAndScheduleTerminalClose(
          null,
          outcome.signal,
          () => federation?.settle(null, outcome.signal),
          errors,
        );
        return;
      }
      this.exitCode = outcome.code;
      this.signalCode = null;
      attempt(() => this.emit('exit', outcome.code, null));
      this._retireAndScheduleTerminalClose(
        outcome.code,
        null,
        () => federation?.settle(outcome.code, null),
        errors,
      );
    }
    _retireAndScheduleTerminalClose(
      code: number | null,
      signal: string | null,
      settleFederation: () => void,
      errors: unknown[] = [],
    ): void {
      try {
        manager.retire(record, [record.parentToChild]);
      } catch (error) {
        errors.push(error);
      }
      this._scheduleTerminalClose(code, signal, errors, settleFederation);
    }
    _scheduleTerminalClose(
      code: number | null,
      signal: string | null,
      errors: unknown[],
      settleFederation: () => void,
    ): void {
      // A flowing local Readable needs one turn to consume its final chunk
      // and one to emit 'end'. Node permits 'end' on either side of 'exit',
      // but ChildProcess 'close' follows stdio EOF.
      queueMicrotask(() => {
        queueMicrotask(() => {
          try {
            this.emit('close', code, signal);
          } catch (error) {
            errors.push(error);
          } finally {
            retireEventEmitterListeners(this);
          }
          manager.finishSettlement(record, errors, settleFederation);
        });
      });
    }
  }

  const handle = new WorkerHandle();
  record.handle = handle;
  record.terminate = (signal, afterDescendants) => handle._terminate(signal, afterDescendants);
  record.killPendingCut = () => handle._killPendingCut();
  record.caughtSignals = 0;
  record.catchSignal = (signal) => handle._catchSignal(signal);
  record.announceDying = (signal) => handle.controlSignal(pid, signal, true);
  record.fail = (code) => handle._fail(code);
  record.peerFail = (error) => handle._peerFail(error);
  manager.admit(record);
  try {
    federation?.commit();
  } catch (error) {
    const errors: unknown[] = [error];
    const attempt = (operation: () => unknown): void => {
      try {
        operation();
      } catch (failure) {
        errors.push(failure);
      }
    };
    fenceWorker(record);
    attempt(() => abortController.abort(error));
    // The Worker exists physically but was never published upstream. Tear it
    // down synchronously: no owner settlement barrier can discover or await it.
    attempt(endWorker);
    attempt(() =>
      manager.retireOwnerDescendants(
        record,
        error instanceof Error ? error : new Error(String(error)),
      ),
    );
    attempt(() => {
      for (const port of Object.values(ports)) port.close();
    });
    attempt(() => manager.finalize(record, handle, [record.parentToChild]));
    attempt(() => federation?.abort());
    throwCollectedErrors(`Worker PID ${String(pid)} launch rollback failed`, errors);
    throw error;
  }

  // Start the IPC port AFTER `record.handle` is wired, so any synchronous
  // `'message'` / `'disconnect'` dispatch sees a fully-constructed
  // handle. The IPC port is otherwise inert (no auto-start).
  handle._startIpc();

  spawnResult.onExit((code) => {
    handle._sealedExit(code);
  });

  // Surface `messageerror` events on the handle so callers don't have
  // to reach into `SpawnWorkerResult` (review §1.10).
  spawnResult.onMessageError((ev) => {
    handle.emit('messageerror', ev);
  });

  // A worker error that escaped worker-entry's try/catch left no child-side
  // stack. The handle appends the parent diagnostic only after all attested
  // child output, then schedules terminal delivery behind local Readable flow.
  spawnResult.onUncaughtError((message, _sealed, invalidOutput) => {
    handle._workerError(message, invalidOutput);
  });

  return handle;
}
