/**
 * What higher layers hand the kernel Worker bootstrap (`worker-entry.ts`). Apart from it: code every
 * realm runs registers a hook, and only a kernel Worker holds the bootstrap that calls them.
 */

import type { WorkerSpawnSpec } from './worker-entry.ts';

declare const WorkerGlobalScope: unknown;

/** A dedicated Worker: has `postMessage`, lacks `window`. A Service or shared Worker has no parent. */
export const isDedicatedWorker =
  typeof WorkerGlobalScope !== 'undefined' &&
  typeof (globalThis as { postMessage?: unknown }).postMessage === 'function' &&
  typeof (globalThis as { window?: unknown }).window === 'undefined';

/**
 * Optional pre-entry hook signature. The kernel calls the hook (when
 * registered) right after publishing the {@link KernelProcessSpec} and
 * right before running the user's entry. Hosts that spawn Node-style
 * children register `installNodeRuntime` from `@riftydev/runtime-js` so
 * the user script sees a fully-shaped `globalThis.process`.
 *
 * The hook MAY throw or return readiness. Throw/rejection is treated like any
 * other entry failure: exit 1 with the stack on stderr.
 */
export type KernelPreEntryHook = (spec: WorkerSpawnSpec) => void | Promise<void>;

let preEntryHook: KernelPreEntryHook | null = null;

/**
 * Register the pre-entry hook (ADR-0039). Idempotent — re-registering
 * replaces the previous hook. Pass `null` to unregister (test teardown).
 *
 * The hook MUST be registered before the `'init'` message arrives;
 * runtime-js's `install-process` module side-effects this at module load,
 * and the host's kernel-worker chunk imports `install-process` before
 * `@riftydev/kernel/worker-entry`.
 */
export function setKernelPreEntryHook(hook: KernelPreEntryHook | null): void {
  preEntryHook = hook;
}

/** Test-only accessor — current pre-entry hook value. */
export function getKernelPreEntryHook(): KernelPreEntryHook | null {
  return preEntryHook;
}

/**
 * Optional drain hook (ADR-0152). For a run-to-completion
 * child (`serve` absent/false) that finished its entry top-level WITHOUT
 * throwing, the kernel `await`s this BEFORE reaping — letting the realm drain
 * its event loop (pending timers/immediates/imports) the way real Node exits on
 * "loop empty", not "top-level resolved". Opaque to the kernel: runtime-js
 * registers a refcount-backed implementation. Resolve = drained cleanly; reject
 * = a recorded unhandledrejection or a drain-cap timeout → treated like any
 * entry failure (stderr + exit 1), preserving "no silent stub".
 *
 * NOT awaited for `serve === true` (servers are kept alive by their own
 * ports, never drain-reaped).
 */
export type KernelDrainHook = (spec: WorkerSpawnSpec) => Promise<void>;

let drainHook: KernelDrainHook | null = null;

/** Register the drain hook (idempotent replace; `null` unregisters). */
export function setKernelDrainHook(hook: KernelDrainHook | null): void {
  drainHook = hook;
}

/**
 * The status of a child whose entry threw a non-exit error: Node's fatal status,
 * `exitCode ?? 1` as the fatal's `'exit'` listeners left it. Registered by the
 * runtime; without one (or a value outside 0..255) it is 1.
 */
export type KernelFatalStatusHook = () => number;

let fatalStatusHook: KernelFatalStatusHook | null = null;

export function getKernelFatalStatusHook(): KernelFatalStatusHook | null {
  return fatalStatusHook;
}

/** Register the fatal-status hook (idempotent replace; `null` unregisters). */
export function setKernelFatalStatusHook(hook: KernelFatalStatusHook | null): void {
  fatalStatusHook = hook;
}

/** Test-only accessor — current drain hook value. */
export function getKernelDrainHook(): KernelDrainHook | null {
  return drainHook;
}

/**
 * Optional prewarm hook invoked on virgin pooled Workers BEFORE `init` arrives.
 * May pre-import entry modules, preload WASM, mount immutable images, or
 * pre-compile cached module factories — never executing guest code.
 */
export interface KernelPrewarmResult {
  readonly entryUrl?: string;
  readonly runEntry?: () => Promise<void>;
}

export type KernelPrewarmHook = (
  payload: unknown,
  isUpdate: boolean,
) => KernelPrewarmResult | undefined | Promise<KernelPrewarmResult | undefined>;

let prewarmHook: KernelPrewarmHook | null = null;

export function setKernelPrewarmHook(hook: KernelPrewarmHook | null): void {
  prewarmHook = hook;
}

export function getKernelPrewarmHook(): KernelPrewarmHook | null {
  return prewarmHook;
}

type KernelInfraPoster = (channel: string, payload: unknown) => void;
let infraPoster: KernelInfraPoster | null = null;

export function setKernelInfraPoster(poster: KernelInfraPoster | null): void {
  infraPoster = poster;
}

export function postKernelInfraMessage(channel: string, payload: unknown): void {
  infraPoster?.(channel, payload);
}

/**
 * A kernel Worker whose entry left the bootstrap out: its parent would wait for the process forever.
 * Every kernel bundle loads this; only the kernel's own `init` makes it throw.
 */
function refuseInitWithoutBootstrap(event: Event): void {
  const message = (event as MessageEvent<{ type?: unknown; spec?: { outputState?: unknown } }>)
    .data;
  if (message?.type !== 'init' || message.spec?.outputState === undefined) return;
  throw new Error(
    "No bootstrap in this kernel Worker: its entry needs a static import '@riftydev/kernel/worker-entry' of the same @riftydev/kernel",
  );
}

if (isDedicatedWorker) globalThis.addEventListener('message', refuseInitWithoutBootstrap);

/** The bootstrap answers `init` from here on. */
export function bootstrapInstalled(): void {
  globalThis.removeEventListener?.('message', refuseInitWithoutBootstrap);
}
