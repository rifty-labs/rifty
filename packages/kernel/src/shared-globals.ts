/**
 * Typed bridge for the cross-realm globals the kernel installs inside a
 * spawned Worker. Two pieces of state leak across module boundaries
 * (kernel worker bootstrap → runtime-js / runtime-wasi builtins, same realm):
 *
 *   1. {@link KernelSyncApi} — JSON and binary call shims backed by one
 *      `SyncRpcClient`. Higher layers delegate sync syscalls without owning
 *      SAB framing.
 *   2. {@link KernelProcessSpec} (ADR-0039) — typed snapshot of the
 *      kernel-owned identity the higher runtime layer needs to build its own
 *      `process`. The kernel never installs a Node-shaped `globalThis.process`;
 *      that Node-API knowledge lives in `@riftydev/runtime-js`.
 *
 *   3. {@link KernelEntryBootstrapEnvelope} — optional runtime-agnostic data
 *      attached to one URL entry. The worker bootstrap publishes it before
 *      the pre-entry hook; higher runtimes select their own protocol and
 *      decode the opaque payload.
 * Values live in the realm's record (`realmRecord`) under string keys (cross-bundle sharing — no
 * module identity to rely on across the Worker boundary). The helpers below
 * are the only sanctioned interface; reaching into the record directly
 * is untyped and leaks `any`.
 */

import { type StdinState, realmRecord } from '@riftydev/io';

/** Type of the in-Worker sync call shim. Narrow so callers stay `any`-free. */
export type KernelSyncCall = (method: string, payload: unknown) => unknown;

/** Binary application payload call on the same SyncRpc ring. */
export type KernelSyncBinaryCall = (method: string, payload: Uint8Array) => unknown;

/**
 * Public surface of the sync-RPC API installed inside the spawned Worker.
 * Both operations are required and publish transactionally (ADR-0366).
 */
export interface KernelSyncApi {
  /** Send a sync request to the parent dispatcher and return its reply. */
  call: KernelSyncCall;
  /** Send a binary sync request to the parent dispatcher and return its reply. */
  callBinary: KernelSyncBinaryCall;
}

/**
 * Stdio + IPC port shape the kernel hands to the higher layer. Identical to
 * {@link WorkerStdioPorts} in `./worker-entry.ts`; redeclared here to keep
 * `shared-globals.ts` import-free of the worker bootstrap module. `ipc`
 * (ADR-0045) carries the fork-mode IPC channel — runtime-js's
 * `installNodeProcessShim` wraps it to expose Node-style `process.send` /
 * `process.on('message', …)` / `process.disconnect()`.
 */
export interface KernelStdioOutputWriter {
  write(bytes: Uint8Array): void;
}

export interface KernelStdioInputReader {
  /** `wait: false` and nothing there: the reader keeps asking until bytes come or {@link unwant}. */
  read(length: number, wait: boolean): Uint8Array | null;
  /**
   * What a read would find now; nothing moves. Its holder too busy to say within `ms` (or a short
   * grace): `'none'`, what it holds is not here yet.
   */
  ready(ms: number): StdinState;
  /** What was read is of a file: known here, whatever its holder does now. */
  file(): boolean;
  /** The reader stopped reading: no more input moves for it. */
  unwant(): void;
  close(): void;
}

export interface KernelProcessOutput {
  readonly stdout: KernelStdioOutputWriter;
  readonly stderr: KernelStdioOutputWriter;
}

export interface KernelProcessStdioPorts {
  readonly input?: KernelStdioInputReader;
  readonly stdout: KernelStdioOutputWriter;
  readonly stderr: KernelStdioOutputWriter;
  /** A hosted thread's: fd 1/2 of its process, where `stdout`/`stderr` are the thread's own streams. */
  readonly processOutput?: KernelProcessOutput;
  readonly stdin: MessagePort;
  readonly ipc: MessagePort;
}

/**
 * Typed snapshot of the kernel-owned identity for a spawned process
 * (ADR-0039). Published on each Worker boot; the higher runtime layer reads it
 * and constructs its own `process` (Node-shaped in `@riftydev/runtime-js`,
 * WASI-shaped in `@riftydev/runtime-wasi`).
 *
 * Field semantics mirror {@link WorkerSpawnSpec}: `argv` / `env` / `cwd` are
 * the spawn-time snapshot (ADR-0019 — `cwd` owned by the `ProcessRecord`);
 * `stdio` ports are the child-side `MessagePort`s the higher layer pipes its
 * `process.stdout` / `process.stderr` into.
 */
export interface KernelProcessSpec {
  readonly pid: number;
  readonly ppid: number;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly stdio: KernelProcessStdioPorts;
  /**
   * Set only by a Worker bootstrap whose parent terminates the Worker on `control:self-exit`
   * (process-manager `_transition` → `_finishTerminal`, no later child frame needed):
   * blocks this thread until then, so Node's `exit()` returns to nothing queued. Absent: an
   * in-process host, the caller unwinds.
   */
  readonly awaitTermination?: () => never;
  /**
   * Set with {@link awaitTermination}: an explicit `exit()` calls it once its end is requested.
   * Output written after it never arrives, as in Node, where nothing runs after `exit()`; without
   * it, work an unwinding realm still runs raced the parent's cut of its output.
   */
  readonly sealOutput?: () => void;
  /** A hosted Worker's second control lane: frames of the realm that serves its ring. */
  readonly hostControl?: MessagePort;
  /** The signals this process's listeners take, for whoever sends one next (`signalBit` mask). */
  readonly catchSignals?: (mask: number) => void;
  /**
   * The realm that serves this one's ring constructs a Worker for it (`hosted-worker.ts`). `null`:
   * this process or thread ended, end its Workers; its creator may be blocked and not say so.
   */
  readonly hostWorker?: (request: HostWorkerRequest | null) => void;
}

/** A Worker's whole init, built by its creator, for the host to construct and post. */
export interface HostWorkerRequest {
  /** The creator's number for it, to end it by. */
  readonly id: number;
  readonly init: unknown;
  readonly transfer: readonly Transferable[];
  /** Between the creator and the host for the Worker's life (`hosted-worker.ts`). */
  readonly events: MessagePort;
  /** A child process, under the pid reserved for it; else a thread of the asking process. */
  readonly child?: boolean;
}

/** Runtime-agnostic metadata attached to one URL worker entry. */
export interface KernelEntryBootstrapEnvelope {
  /** Higher-layer protocol discriminator; kernel does not interpret it. */
  readonly protocol: string;
  /** Structured-cloneable higher-layer data; kernel keeps it opaque. */
  readonly payload: unknown;
}

/** Existing hook keys exported for cross-package compatibility/tests. */
export const KERNEL_SYNC_CALL_KEY = '__riftyKernelSyncCall' as const;
export const KERNEL_SYNC_BINARY_CALL_KEY = '__riftyKernelSyncBinaryCall' as const;
export const KERNEL_PROCESS_SPEC_KEY = '__riftyProcessSpec__' as const;
export const KERNEL_ENTRY_BOOTSTRAP_KEY = '__riftyKernelEntryBootstrap__' as const;
export const KERNEL_GUEST_DEATH_KEY = '__riftyGuestDeath__' as const;
export const KERNEL_LAST_WORKER_END_KEY = '__riftyLastWorkerEnd__' as const;
interface GlobalWithKernelHooks {
  [KERNEL_SYNC_CALL_KEY]?: KernelSyncCall;
  [KERNEL_SYNC_BINARY_CALL_KEY]?: KernelSyncBinaryCall;
  [KERNEL_PROCESS_SPEC_KEY]?: KernelProcessSpec;
  [KERNEL_ENTRY_BOOTSTRAP_KEY]?: KernelEntryBootstrapEnvelope | null;
}

function asGlobal(): GlobalWithKernelHooks {
  return realmRecord as unknown as GlobalWithKernelHooks;
}

/**
 * Install both sync-call shims as one publication transaction. Idempotent —
 * re-publishing overwrites configurable non-enumerable values.
 */
export function publishKernelSyncApi(api: KernelSyncApi): void {
  if (typeof api.call !== 'function' || typeof api.callBinary !== 'function') {
    throw new TypeError('publishKernelSyncApi: JSON and binary calls are required');
  }
  const callBefore = Object.getOwnPropertyDescriptor(realmRecord, KERNEL_SYNC_CALL_KEY);
  const binaryBefore = Object.getOwnPropertyDescriptor(realmRecord, KERNEL_SYNC_BINARY_CALL_KEY);
  let callPublished = false;
  try {
    defineSyncCall(KERNEL_SYNC_CALL_KEY, api.call);
    callPublished = true;
    defineSyncCall(KERNEL_SYNC_BINARY_CALL_KEY, api.callBinary);
  } catch (err) {
    if (callPublished) restoreProperty(KERNEL_SYNC_CALL_KEY, callBefore);
    restoreProperty(KERNEL_SYNC_BINARY_CALL_KEY, binaryBefore);
    throw err;
  }
}

/**
 * Read the sync-call API published in this realm; `null` when the kernel
 * bootstrap hasn't run. The returned `call` is the canonical entry point —
 * higher layers MUST use it, not `realmRecord[KERNEL_SYNC_CALL_KEY]`.
 */
export function readKernelSyncApi(): KernelSyncApi | null {
  const call = asGlobal()[KERNEL_SYNC_CALL_KEY];
  const callBinary = asGlobal()[KERNEL_SYNC_BINARY_CALL_KEY];
  if (call === undefined && callBinary === undefined) return null;
  if (call === undefined) {
    throw new TypeError('readKernelSyncApi: partial publication (JSON call missing)');
  }
  if (callBinary === undefined) {
    throw new TypeError('readKernelSyncApi: partial publication (binary call missing)');
  }
  if (typeof call !== 'function' || typeof callBinary !== 'function') {
    throw new TypeError('readKernelSyncApi: published JSON and binary calls must be functions');
  }
  return { call, callBinary };
}

function defineSyncCall(
  key: typeof KERNEL_SYNC_CALL_KEY | typeof KERNEL_SYNC_BINARY_CALL_KEY,
  value: KernelSyncCall | KernelSyncBinaryCall,
): void {
  Object.defineProperty(realmRecord, key, {
    value,
    writable: false,
    configurable: true,
    enumerable: false,
  });
}

function restoreProperty(key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor === undefined) {
    Reflect.deleteProperty(realmRecord, key);
    return;
  }
  Object.defineProperty(realmRecord, key, descriptor);
}

/**
 * Install the per-process {@link KernelProcessSpec} in this realm's record
 * as a non-enumerable value (ADR-0039). The worker bootstrap calls this once
 * per spawn, after attaching the SAB ring and before the optional pre-entry
 * hook (the runtime-js installer that builds the Node `process`). Idempotent —
 * re-publishing overwrites (configurable: true).
 */
export function publishKernelProcessSpec(spec: KernelProcessSpec): void {
  Object.defineProperty(realmRecord, KERNEL_PROCESS_SPEC_KEY, {
    value: spec,
    writable: false,
    configurable: true,
    enumerable: false,
  });
}

/**
 * Read the {@link KernelProcessSpec} published in this realm (ADR-0039);
 * `null` when the bootstrap hasn't run — e.g. on the main realm, a worker
 * created outside `kernel.spawnWorker`, or before the `'init'` message.
 *
 * Consumers: runtime-js's `installNodeProcessShim` (Node-shape `process`) and
 * runtime-wasi's worker entry (minimal WASI-shaped `process` proxy).
 */
export function readKernelProcessSpec(): KernelProcessSpec | null {
  return asGlobal()[KERNEL_PROCESS_SPEC_KEY] ?? null;
}

/** `pid` is this realm's own process, not one it runs for it. */
export function isRealmProcess(pid: number): boolean {
  return readKernelProcessSpec()?.pid === pid;
}

/**
 * Publish the bootstrap envelope for this realm's URL entry. `null` records
 * that the entry carries no envelope and clears any prior test-host value.
 * The property is non-enumerable so it does not leak into ordinary global
 * discovery; the higher runtime reads it through {@link readKernelEntryBootstrap}.
 */
export function publishKernelEntryBootstrap(bootstrap: KernelEntryBootstrapEnvelope | null): void {
  Object.defineProperty(realmRecord, KERNEL_ENTRY_BOOTSTRAP_KEY, {
    value: bootstrap,
    writable: false,
    configurable: true,
    enumerable: false,
  });
}

/** Read this entry's bootstrap envelope; `null` when absent or unpublished. */
export function readKernelEntryBootstrap(): KernelEntryBootstrapEnvelope | null {
  return asGlobal()[KERNEL_ENTRY_BOOTSTRAP_KEY] ?? null;
}

interface GuestDeath {
  dead: boolean;
  /** The parent's word, which needs no turn of this realm's loop. */
  told?: () => boolean;
  /** The terminal of a program this realm cannot stop there; null while it runs. */
  ended?: (() => unknown) | undefined;
  readonly runs: Set<() => void>;
}

/**
 * Realm-wide (every kernel bundle copy in this realm shares it): the program of this realm's own process died of a signal, and
 * the realm goes on for its live descendants (ADR-0651). Its code may still be resumed (an engine's
 * promise), so the border is on the program's side: whatever it does outward asks
 * {@link assertGuestAlive}; the realm's work for a descendant (its fs calls, its inherited output)
 * takes the same channels and never asks.
 */
function guestDeath(): GuestDeath {
  const realm = realmRecord as Record<string, unknown>;
  const existing = realm[KERNEL_GUEST_DEATH_KEY];
  if (existing !== undefined) return existing as GuestDeath;
  const created: GuestDeath = { dead: false, runs: new Set() };
  Object.defineProperty(realm, KERNEL_GUEST_DEATH_KEY, { value: created, configurable: true });
  return created;
}

export function isGuestDead(): boolean {
  const state = (realmRecord as Record<string, unknown>)[KERNEL_GUEST_DEATH_KEY] as
    | GuestDeath
    | undefined;
  if (state === undefined) return false;
  if (!state.dead && state.told?.() === true) guestDied();
  return state.dead;
}

export function watchGuestDeath(told: () => boolean): void {
  guestDeath().told = told;
}

export function guestDied(): void {
  const state = guestDeath();
  state.dead = true;
  for (const run of [...state.runs]) run();
  state.runs.clear();
}

/** Returns its cancel. */
export function atGuestDeath(run: () => void): () => void {
  const { runs } = guestDeath();
  runs.add(run);
  return () => {
    runs.delete(run);
  };
}

/**
 * A realm that cannot stop its program at its terminal (no-COI: one realm for every command), where
 * Node runs nothing after it: `ended` reads that terminal, which the program's later calls throw
 * (its promise jobs still run); null for none. ADR-0445, the border of ADR-0651 for a living realm.
 */
export function watchGuestEnd(ended: (() => unknown) | null): void {
  guestDeath().ended = ended ?? undefined;
}

/** A dead program's call does not return: the exit signal unwinds it, and nothing reports that. */
export function assertGuestAlive(): void {
  if (isGuestDead())
    throw Object.assign(new Error('this process died of a signal'), {
      code: 'RIFTY_PROCESS_EXIT',
      exitCode: 0,
    });
  const state = (realmRecord as Record<string, unknown>)[KERNEL_GUEST_DEATH_KEY] as
    | GuestDeath
    | undefined;
  const terminal = state?.ended?.();
  if (terminal !== null && terminal !== undefined) throw terminal;
}

// A program may put a clock of its own over it later.
const hostNow = /* @__PURE__ */ performance.now.bind(performance);

/**
 * ADR-0548: this realm `terminate()`d a Worker it made, now (`performance.now()`). A creator that
 * ends right after drops that Worker's termination notice and keeps its own thread; one that ends
 * itself reads {@link lastWorkerEnd} to outlive it. Realm-wide: a realm holds two kernel copies.
 */
export function noteWorkerEnd(): void {
  Object.defineProperty(realmRecord, KERNEL_LAST_WORKER_END_KEY, {
    value: hostNow(),
    configurable: true,
  });
}

export function lastWorkerEnd(): number | undefined {
  const value = (realmRecord as Record<string, unknown>)[KERNEL_LAST_WORKER_END_KEY];
  return typeof value === 'number' ? value : undefined;
}
