/**
 * Virgin pre-warmed Worker pool for `@riftydev/kernel`.
 *
 * Each pooled Worker is a brand-new, unused Worker that has already booted
 * `kernel-worker-entry` + host prewarm hooks (e.g., `node-entry-main`, QuickJS
 * WASM, read-only npm image, pre-compiled module factories) BEFORE any guest
 * program runs. A pooled Worker executes AT MOST ONE guest process and is
 * terminated on exit — zero guest state can leak across commands.
 */

import { type WorkerLike, hasWorkerFactoryForTests, makeKernelWorker } from './worker-like.ts';

export interface KernelWorkerPoolConfig {
  /** Number of virgin idle Workers to keep ready per URL. `0` disables pooling. */
  readonly size: number;
  /** Delay before spawning a replacement Worker after checkout (avoids CPU contention with short commands). */
  readonly replenishDelayMs?: number;
  /** Build the initial prewarm payload posted to each freshly created pool Worker. */
  readonly buildPrewarmPayload?: () => unknown;
  /** Receive async infra messages posted back by running child Workers (e.g., prepared-cache entries). */
  readonly onInfraMessage?: (channel: string, payload: unknown) => void;
}

interface PooledWorker {
  readonly url: string;
  readonly worker: WorkerLike;
  ready: boolean;
  readonly onMessage: (ev: MessageEvent) => void;
  readonly onError: (ev: MessageEvent) => void;
}

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);

let poolConfig: KernelWorkerPoolConfig | null = null;
const idleByUrl = new Map<string, PooledWorker[]>();
const replenishTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingReplenishUrls = new Set<string>();
const pendingBroadcasts: unknown[] = [];
let activeCheckedOut = 0;

function normalizeUrl(url: string | URL): string {
  return typeof url === 'string' ? url : url.href;
}

function detachPooledListeners(entry: PooledWorker): void {
  try {
    entry.worker.removeEventListener('message', entry.onMessage);
    entry.worker.removeEventListener('error', entry.onError);
  } catch {
    /* ignore */
  }
}

function removeFromIdle(entry: PooledWorker): void {
  const list = idleByUrl.get(entry.url);
  if (!list) return;
  const idx = list.indexOf(entry);
  if (idx !== -1) list.splice(idx, 1);
  if (list.length === 0) idleByUrl.delete(entry.url);
}

function spawnIdleWorker(urlStr: string): void {
  if (!poolConfig || poolConfig.size <= 0 || hasWorkerFactoryForTests()) return;
  let list = idleByUrl.get(urlStr);
  if (!list) {
    list = [];
    idleByUrl.set(urlStr, list);
  }
  if (list.length >= poolConfig.size) return;

  let worker: WorkerLike;
  try {
    worker = makeKernelWorker(urlStr);
  } catch {
    return;
  }

  const entry: PooledWorker = {
    url: urlStr,
    worker,
    ready: false,
    onMessage(ev: MessageEvent) {
      const data = ev.data as { readonly type?: unknown } | null | undefined;
      if (data && data.type === 'prewarm-ready') {
        entry.ready = true;
      }
    },
    onError(ev: MessageEvent) {
      ev.preventDefault?.();
      removeFromIdle(entry);
      detachPooledListeners(entry);
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    },
  };
  worker.addEventListener('message', entry.onMessage);
  worker.addEventListener('error', entry.onError);
  list.push(entry);

  try {
    const payload = poolConfig.buildPrewarmPayload?.();
    worker.postMessage({ type: 'prewarm', payload });
  } catch {
    removeFromIdle(entry);
    detachPooledListeners(entry);
    try {
      worker.terminate();
    } catch {
      /* ignore */
    }
  }
}

function flushDeferredPoolWork(): void {
  if (!poolConfig || poolConfig.size <= 0 || hasWorkerFactoryForTests()) return;
  if (pendingBroadcasts.length > 0) {
    const queued = pendingBroadcasts.splice(0);
    for (const payload of queued) {
      for (const list of idleByUrl.values()) {
        for (const entry of list) {
          try {
            entry.worker.postMessage({ type: 'prewarm-update', payload });
          } catch {
            /* ignore */
          }
        }
      }
    }
  }
  if (pendingReplenishUrls.size > 0) {
    const urls = [...pendingReplenishUrls];
    pendingReplenishUrls.clear();
    for (const urlStr of urls) scheduleReplenish(urlStr);
  }
}

function scheduleReplenish(urlStr: string): void {
  if (!poolConfig || poolConfig.size <= 0 || hasWorkerFactoryForTests()) return;
  const list = idleByUrl.get(urlStr);
  if (list && list.length >= poolConfig.size) return;
  // Avoid contending with an active command on the Owner thread while idle slots remain.
  if (activeCheckedOut > 0 && list && list.length > 0) {
    pendingReplenishUrls.add(urlStr);
    return;
  }
  if (replenishTimers.has(urlStr)) return;
  const delay = activeCheckedOut === 0 ? 0 : (poolConfig.replenishDelayMs ?? 35);
  const timer = HOST_SET_TIMEOUT(() => {
    replenishTimers.delete(urlStr);
    if (!poolConfig || poolConfig.size <= 0) return;
    if (activeCheckedOut > 0 && (idleByUrl.get(urlStr)?.length ?? 0) > 0) {
      pendingReplenishUrls.add(urlStr);
      return;
    }
    const current = idleByUrl.get(urlStr);
    const have = current ? current.length : 0;
    if (have < poolConfig.size) {
      // Spawn one per tick so replenishment does not burst CPU.
      spawnIdleWorker(urlStr);
      if (have + 1 < poolConfig.size) scheduleReplenish(urlStr);
    }
  }, delay);
  replenishTimers.set(urlStr, timer);
}

export function notifyKernelWorkerSettled(): void {
  if (activeCheckedOut > 0) activeCheckedOut--;
  if (activeCheckedOut === 0) {
    flushDeferredPoolWork();
  }
}

export function configureKernelWorkerPool(config: KernelWorkerPoolConfig | null): void {
  if (config === null) {
    disposeKernelWorkerPool();
    poolConfig = null;
    return;
  }
  poolConfig = config;
}

export function warmKernelWorkerPool(url: string | URL, count?: number): void {
  if (!poolConfig || poolConfig.size <= 0 || hasWorkerFactoryForTests()) return;
  const urlStr = normalizeUrl(url);
  const target = Math.min(count ?? poolConfig.size, poolConfig.size);
  const have = idleByUrl.get(urlStr)?.length ?? 0;
  for (let i = have; i < target; i++) {
    spawnIdleWorker(urlStr);
  }
}

export function broadcastKernelWorkerPrewarmUpdate(payload: unknown): void {
  if (activeCheckedOut > 0) {
    pendingBroadcasts.push(payload);
    return;
  }
  for (const list of idleByUrl.values()) {
    for (const entry of list) {
      try {
        entry.worker.postMessage({ type: 'prewarm-update', payload });
      } catch {
        /* ignore */
      }
    }
  }
}

export function acquireKernelWorker(url: string | URL): {
  readonly worker: WorkerLike;
  readonly pooled: boolean;
  readonly wasReady: boolean;
  readonly counted: boolean;
} {
  if (!poolConfig || poolConfig.size <= 0 || hasWorkerFactoryForTests()) {
    return { worker: makeKernelWorker(url), pooled: false, wasReady: false, counted: false };
  }
  activeCheckedOut++;
  const urlStr = normalizeUrl(url);
  const list = idleByUrl.get(urlStr);
  if (list && list.length > 0) {
    // Prefer a Worker that already completed prewarm.
    const readyIdx = list.findIndex((e) => e.ready);
    const idx = readyIdx !== -1 ? readyIdx : 0;
    const [entry] = list.splice(idx, 1);
    if (list.length === 0) idleByUrl.delete(urlStr);
    if (entry) {
      detachPooledListeners(entry);
      scheduleReplenish(urlStr);
      return { worker: entry.worker, pooled: true, wasReady: entry.ready, counted: true };
    }
  }
  scheduleReplenish(urlStr);
  return { worker: makeKernelWorker(url), pooled: false, wasReady: false, counted: true };
}

export function handleKernelInfraMessage(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    readonly type?: unknown;
    readonly channel?: unknown;
    readonly payload?: unknown;
  };
  if (candidate.type !== 'rifty:infra' || typeof candidate.channel !== 'string') return false;
  try {
    poolConfig?.onInfraMessage?.(candidate.channel, candidate.payload);
  } catch {
    /* infra callbacks never fail the child process */
  }
  return true;
}

export function disposeKernelWorkerPool(): void {
  for (const timer of replenishTimers.values()) HOST_CLEAR_TIMEOUT(timer);
  replenishTimers.clear();
  pendingReplenishUrls.clear();
  pendingBroadcasts.length = 0;
  activeCheckedOut = 0;
  for (const list of idleByUrl.values()) {
    for (const entry of list) {
      detachPooledListeners(entry);
      try {
        entry.worker.terminate();
      } catch {
        /* ignore */
      }
    }
  }
  idleByUrl.clear();
}
