import type { Readable, SignalName, Writable } from '@riftydev/io';
import type { EventEmitter } from './internal/event-emitter.ts';
import type { TtyMode } from './process-control-frame.ts';
import type { WorkerStdioPorts } from './worker-entry.ts';
import type { WorkerInputSource } from './worker-stdin.ts';

export interface ProcessIO {
  /** Publish a handler process's terminal outcome through its manager. */
  complete(code: number): boolean;
  write(stream: 'stdout' | 'stderr', chunk: string | Uint8Array): void;
  /** Send a structured IPC message (used by fork). */
  send(message: unknown): void;
  /** Listen for incoming IPC messages. */
  onMessage(handler: (msg: unknown) => void): () => void;
  /**
   * Takes the signals sent to this process, or that one `only`: false when it has no listener (the
   * default action). `undefined`: it takes none from here on.
   */
  onSignal(catchSignal: ((signal: SignalName) => boolean) | undefined, only?: SignalName): void;
  /** Resolve when the parent calls `kill` or the handler returns. */
  signal: AbortSignal;
}

/** Handler-based or kernel-Worker process; raw stdio ports exist only on Worker handles. */
export type ProcessHandleKind = 'same-realm' | 'worker';

export interface ProcessListeningControl {
  /** Kernel-attested process identity; never accepted from the guest frame. */
  readonly pid: number;
  readonly ports: number[];
  readonly previewScope?: string;
}

interface ProcessHandleBase extends EventEmitter {
  readonly pid: number;
  readonly ppid: number;
  /** The command line, as `/proc/<pid>/cmdline`. */
  readonly command: string;
  /** Per-ADR-0019: cwd is process-scoped state owned by the record. */
  readonly cwd: string;
  /** Mutate the record's cwd. The caller is responsible for validating the path. */
  setCwd(next: string): void;
  exitCode: number | null;
  signalCode: string | null;
  /** The hard end: no listener of the process runs. */
  kill(signal?: string): boolean;
  /** kill(2): the process's listener runs, or the default action does. False once it ended. */
  signal(signal: SignalName): boolean;
  /** The terminal's signal, for this process and each descendant (`SignalDelivery.tree`). */
  signalTree(signal: SignalName): boolean;
  controlKill?(pid: number, signal: string): boolean;
  /** {@link signal} for descendant `pid`, whose Worker this process's realm hosts. */
  controlSignal?(pid: number, signal: SignalName, dying?: true): boolean;
}

/** What the root uses of the realm that hosts a process. */
export type ProcessRoute = Pick<ProcessHandleBase, 'emit' | 'controlKill' | 'controlSignal'>;

/** Handler process; its control loop may own an external Worker (ADR-0539). */
export interface SameRealmProcessHandle extends ProcessHandleBase {
  readonly kind: 'same-realm';
  /** A handler that starts to run something else says so here, as execve does. */
  command: string;
  readonly ports?: undefined;
  /** Send a message into the child (for `fork`-style IPC). */
  send(message: unknown): boolean;
}

/**
 * Worker-backed `spawnWorker(...)` handle — `ports` is always present.
 * Carries fork-mode IPC (ADR-0045) over the dedicated parent↔child
 * `MessagePort` pair: {@link send} posts a frame to the worker, the worker's
 * reciprocal `process.send` surfaces as a `'message'` event here, and
 * {@link disconnect} closes the channel.
 *
 * Stdio accessors (`stdout` / `stderr` / `stdin`) wrap the underlying
 * `MessagePort` triple as `@riftydev/io` streams — the supported surface for
 * parent-side stdio. The raw `ports` field is kept for tooling that needs the
 * `MessagePort` objects directly; prefer the accessors.
 */
export interface WorkerProcessHandle extends ProcessHandleBase {
  readonly kind: 'worker';
  /**
   * @deprecated Prefer `stdout()` / `stderr()` / `stdin()`. The raw triple
   * is kept for an interim release to unblock M11's `WasiProcessHandle`
   * dispatch experiments; remove when no consumer reaches for it directly.
   */
  readonly ports: WorkerStdioPorts;
  /**
   * Read-side of the worker's stdout. Pushes `Uint8Array` chunks as the
   * worker writes; emits `'end'` after `push(null)` on worker exit. Same
   * instance is returned on repeated calls (singleton per handle).
   */
  stdout(): Readable;
  /** Read-side of the worker's stderr. Same shape as {@link stdout}. */
  stderr(): Readable;
  /**
   * Write-side of the worker's stdin. `write(chunk)` posts `chunk` to the
   * worker's stdin port; `end()` posts explicit EOF, then closes the data port.
   * Same instance is returned on repeated calls.
   */
  stdin(): Writable;
  /**
   * Instead of {@link stdin}: the child's fd 0 reads `source` (a terminal) as it reads,
   * nothing taken ahead (`WorkerInput`). `fail`: the source's read rejected. Returns the
   * detach, which withdraws a read in flight.
   */
  attachStdin(source: WorkerInputSource, fail: (error: unknown) => void): () => void;
  /**
   * Send an IPC message to the worker child (ADR-0045). Returns `false`
   * after `disconnect()` or worker exit (matches Node's `subprocess.send`
   * behaviour); `true` when the message is posted. A clone failure (a
   * `DataCloneError`, a guest getter's throw) throws here, the port open.
   * `transfer` moves with it (a detached sender's buffer, a port into the child).
   */
  send(message: unknown, transfer?: readonly Transferable[]): boolean;
  /** Deliver a live terminal grid update over the physical control plane. */
  resize(cols: number, rows: number): boolean;
  /**
   * Logically disconnect user IPC (ADR-0045). Idempotent. The physical port
   * remains available for process controls such as TTY resize until exit.
   */
  disconnect(): void;
  controlKill(pid: number, signal: string): boolean;
  controlSignal(pid: number, signal: SignalName, dying?: true): boolean;
  onListeningControl(listener: (control: ProcessListeningControl) => void): () => void;
  /**
   * The child's terminal mode events, in order (ADR-0619): its own (no `pid`), or relayed
   * from descendant `pid`.
   */
  onTtyMode(listener: TtyModeListener): () => void;
}

export type TtyModeListener = (mode: TtyMode, pid?: number) => void;

/**
 * Public handle. Sealed discriminated union of {@link SameRealmProcessHandle}
 * and {@link WorkerProcessHandle}. Branch on `handle.kind` for type narrowing.
 */
export type ProcessHandle = SameRealmProcessHandle | WorkerProcessHandle;

export interface ProcessSnapshot {
  readonly pid: number;
  readonly ppid: number;
  readonly command: string;
}
