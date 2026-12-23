/**
 * The Worker globals rifty reads after a guest realm has lost them (ADR-0634): `hideBrowserGlobals`
 * (`@riftydev/runtime-js`) parks them under this symbol, as `HOST_FETCH` does the host's fetch. A
 * Worker bootstrap and its entry can hold separate copies of io.
 */
const HOST_GLOBALS = Symbol.for('rifty.host.globals');

export interface HostGlobals {
  readonly Worker?: typeof Worker;
  readonly XMLHttpRequest?: typeof XMLHttpRequest;
  readonly WorkerGlobalScope?: unknown;
  readonly location?: Location;
  readonly crossOriginIsolated?: boolean;
  /** A dedicated Worker's, to its parent. */
  readonly postMessage?: (message: unknown, transfer?: Transferable[]) => void;
}

/** The parked ones, or the realm's own while no guest ran. */
export function hostGlobals(): HostGlobals {
  return (
    (globalThis as { [HOST_GLOBALS]?: HostGlobals })[HOST_GLOBALS] ?? (globalThis as HostGlobals)
  );
}

/** Parks them. False once parked: the realm's guest already runs. */
export function parkHostGlobals(): boolean {
  if (Object.hasOwn(globalThis, HOST_GLOBALS)) return false;
  const { Worker, XMLHttpRequest, WorkerGlobalScope, location, crossOriginIsolated, postMessage } =
    globalThis as HostGlobals;
  Object.defineProperty(globalThis, HOST_GLOBALS, {
    value: {
      Worker,
      XMLHttpRequest,
      WorkerGlobalScope,
      location,
      crossOriginIsolated,
      postMessage: postMessage?.bind(globalThis),
    } satisfies HostGlobals,
  });
  return true;
}
