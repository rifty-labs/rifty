import {
  DEFAULT_PAYLOAD_CAPACITY,
  SabRing,
  type SyncRpcCallerContext,
  type SyncRpcDispatcher,
  type WorkerLike,
  type WorkerPrewarmMessage,
  createSabRing,
  setKernelWorkerHostHooks,
} from '@riftydev/kernel';
import { getPrecompiledSqliteWasmModule } from './sqlite-wasm-provider.ts';

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);

const DEFAULT_STANDBY_POOL_SIZE = 5;
const REFILL_IDLE_DELAY_MS = 200;
const REFILL_STAGGER_MS = 30;

type BridgeToOwnerMessage =
  | {
      readonly type: 'bridge:spawn';
      readonly workerId: number;
      readonly url: string;
      readonly init: Record<string, unknown>;
      readonly extraTransfer: Transferable[];
      readonly directOwnerRing: SharedArrayBuffer;
      readonly directOwnerRingCapacity: number;
    }
  | {
      readonly type: 'bridge:post';
      readonly workerId: number;
      readonly message: unknown;
      readonly extraTransfer: Transferable[];
    }
  | {
      readonly type: 'bridge:terminate';
      readonly workerId: number;
    };

type OwnerToBridgeMessage =
  | { readonly type: 'bridge:message'; readonly workerId: number; readonly data: unknown }
  | {
      readonly type: 'bridge:error';
      readonly workerId: number;
      readonly message: string;
      readonly filename: string;
      readonly lineno: number;
    }
  | { readonly type: 'bridge:messageerror'; readonly workerId: number };

interface BridgedChildRecord {
  readonly worker: WorkerLike;
  readonly ring: SabRing;
  alive: boolean;
  readonly cleanup: () => void;
}

export interface OwnerWorkerBridgeController {
  dispose(): void;
}

/**
 * Owner-side virgin standby Worker pool + 1-hop worker_threads bridge.
 *
 * 1. Keeps up to `poolSize` virgin standby Workers that have only loaded static
 *    `kernel-worker` + `node-worker` bundles (zero guest state). Any Worker that
 *    runs guest code is terminated on exit and never reused.
 * 2. Gives every spawned Node Worker an `ownerBridgePort`. When that child spawns
 *    a `worker_thread`, the owner supplies a pre-warmed Worker and attaches its
 *    `directOwnerRing` directly to the owner's `SyncRpcDispatcher` (1 hop for all
 *    FS/SQLite/twin/cache RPCs, bypassing the parent Worker completely).
 */
export function installOwnerWorkerBridge(options: {
  readonly dispatcher: SyncRpcDispatcher;
  readonly kernelWorkerUrl: string;
  readonly nodeEntryWorkerUrl: string;
  readonly poolSize?: number;
  readonly sqliteEpochSab?: SharedArrayBuffer | null;
}): OwnerWorkerBridgeController {
  const { dispatcher, kernelWorkerUrl, nodeEntryWorkerUrl, sqliteEpochSab } = options;
  const targetPoolSize =
    typeof Worker === 'function' ? (options.poolSize ?? DEFAULT_STANDBY_POOL_SIZE) : 0;

  let disposed = false;
  const standby: WorkerLike[] = [];
  let refillTimer: ReturnType<typeof setTimeout> | null = null;
  let activeWorkers = 0;

  const createVirginWorker = (): WorkerLike => {
    const worker = new Worker(kernelWorkerUrl, { type: 'module' }) as unknown as WorkerLike;
    const mod = getPrecompiledSqliteWasmModule();
    const prewarm: WorkerPrewarmMessage = {
      type: 'prewarm',
      url: nodeEntryWorkerUrl,
      ...(mod ? { sqliteWasmModule: mod } : {}),
      ...(sqliteEpochSab ? { sqliteEpochSab } : {}),
    };
    worker.postMessage(prewarm);
    return worker;
  };

  const cancelRefill = (): void => {
    if (refillTimer !== null) {
      HOST_CLEAR_TIMEOUT(refillTimer);
      refillTimer = null;
    }
  };

  const scheduleRefill = (delayMs: number): void => {
    if (disposed || targetPoolSize <= 0) return;
    cancelRefill();
    // Never spawn standby workers while any guest Worker is active — refilling
    // mid-command steals CPU cores and inflates load during bursts.
    if (activeWorkers > 0 || standby.length >= targetPoolSize) return;
    refillTimer = HOST_SET_TIMEOUT(() => {
      refillTimer = null;
      if (disposed || activeWorkers > 0 || standby.length >= targetPoolSize) return;
      try {
        standby.push(createVirginWorker());
      } catch {
        return;
      }
      if (standby.length < targetPoolSize && activeWorkers === 0) {
        scheduleRefill(REFILL_STAGGER_MS);
      }
    }, delayMs);
  };

  const onWorkerStarted = (): void => {
    activeWorkers++;
    cancelRefill();
  };

  const onWorkerEnded = (): void => {
    if (activeWorkers > 0) activeWorkers--;
    if (activeWorkers === 0 && standby.length < targetPoolSize) {
      scheduleRefill(REFILL_IDLE_DELAY_MS);
    }
  };

  // Start filling the standby pool in the background after owner boot.
  if (targetPoolSize > 0) {
    scheduleRefill(20);
  }

  const acquireRealWorker = (url: string | URL, entryUrl?: string): WorkerLike => {
    const urlStr = String(url);
    if (
      !disposed &&
      urlStr === kernelWorkerUrl &&
      entryUrl === nodeEntryWorkerUrl &&
      standby.length > 0
    ) {
      return standby.pop()!;
    }
    return new Worker(url, { type: 'module' }) as unknown as WorkerLike;
  };

  const openBridgePorts = new Set<MessagePort>();
  const allBridgedChildren = new Set<BridgedChildRecord>();

  const attachBridgePort = (port: MessagePort, parentContext: SyncRpcCallerContext): void => {
    openBridgePorts.add(port);
    const children = new Map<number, BridgedChildRecord>();

    const cleanupChild = (workerId: number, terminate: boolean): void => {
      const child = children.get(workerId);
      if (!child) return;
      children.delete(workerId);
      allBridgedChildren.delete(child);
      child.alive = false;
      child.cleanup();
      onWorkerEnded();
      try {
        dispatcher.detach(child.ring);
      } catch {
        // ignore
      }
      if (terminate) {
        try {
          child.worker.terminate();
        } catch {
          // ignore
        }
      }
    };

    const cleanupAll = (): void => {
      openBridgePorts.delete(port);
      for (const workerId of [...children.keys()]) {
        cleanupChild(workerId, true);
      }
      try {
        port.onmessage = null;
        port.close();
      } catch {
        // ignore
      }
    };

    parentContext.detached?.addEventListener('abort', cleanupAll, { once: true });

    port.onmessage = (ev: MessageEvent) => {
      if (disposed || parentContext.detached?.aborted) return;
      const msg = ev.data as BridgeToOwnerMessage | undefined;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'bridge:spawn') {
        const entry = (msg.init as { spec?: { entry?: { kind?: string; url?: string } } }).spec
          ?.entry;
        const entryUrl = entry?.kind === 'url' ? entry.url : undefined;
        onWorkerStarted();
        const realWorker = acquireRealWorker(msg.url, entryUrl);
        const directRing = SabRing.attach(
          msg.directOwnerRing,
          msg.directOwnerRingCapacity || DEFAULT_PAYLOAD_CAPACITY,
        );
        const childRecord: BridgedChildRecord = {
          worker: realWorker,
          ring: directRing,
          alive: true,
          cleanup: () => {
            realWorker.removeEventListener('message', onMessage);
            realWorker.removeEventListener('error', onError);
            realWorker.removeEventListener('messageerror', onMessageError);
          },
        };
        const childCaller = dispatcher.attach(directRing, {
          callerPid: parentContext.callerPid,
          canResume: () => childRecord.alive && parentContext.canResume?.() !== false,
        });

        const onMessage = (wev: MessageEvent) => {
          try {
            port.postMessage({
              type: 'bridge:message',
              workerId: msg.workerId,
              data: wev.data,
            } satisfies OwnerToBridgeMessage);
          } catch {
            // bridge port closed
          }
        };
        const onError = (wev: MessageEvent) => {
          wev.preventDefault?.();
          const e = wev as unknown as { message?: unknown; filename?: unknown; lineno?: unknown };
          try {
            port.postMessage({
              type: 'bridge:error',
              workerId: msg.workerId,
              message: typeof e.message === 'string' ? e.message : 'Worker error',
              filename: typeof e.filename === 'string' ? e.filename : '',
              lineno: typeof e.lineno === 'number' ? e.lineno : 0,
            } satisfies OwnerToBridgeMessage);
          } catch {
            // bridge port closed
          }
        };
        const onMessageError = () => {
          try {
            port.postMessage({
              type: 'bridge:messageerror',
              workerId: msg.workerId,
            } satisfies OwnerToBridgeMessage);
          } catch {
            // bridge port closed
          }
        };

        realWorker.addEventListener('message', onMessage);
        realWorker.addEventListener('error', onError);
        realWorker.addEventListener('messageerror', onMessageError);
        children.set(msg.workerId, childRecord);
        allBridgedChildren.add(childRecord);

        // Give nested workers their own bridge port so grandchildren also get 1-hop owner RPC.
        const subBridge = new MessageChannel();
        attachBridgePort(subBridge.port1, childCaller);

        const mod = getPrecompiledSqliteWasmModule();
        const forwardedInit: Record<string, unknown> = {
          ...msg.init,
          directOwnerRing: msg.directOwnerRing,
          directOwnerRingCapacity: msg.directOwnerRingCapacity,
          ownerBridgePort: subBridge.port2,
          ...(mod ? { sqliteWasmModule: mod } : {}),
          ...(sqliteEpochSab ? { sqliteEpochSab } : {}),
        };
        const spec = (msg.init as { spec?: { stdio?: Record<string, Transferable> } }).spec;
        const fixedPorts: Transferable[] = spec?.stdio
          ? [spec.stdio.stdout!, spec.stdio.stderr!, spec.stdio.stdin!, spec.stdio.ipc!]
          : [];
        realWorker.postMessage(forwardedInit, [
          ...fixedPorts,
          ...msg.extraTransfer,
          subBridge.port2,
        ]);
        return;
      }

      if (msg.type === 'bridge:post') {
        const child = children.get(msg.workerId);
        if (!child || !child.alive) return;
        child.worker.postMessage(msg.message, msg.extraTransfer);
        return;
      }

      if (msg.type === 'bridge:terminate') {
        cleanupChild(msg.workerId, true);
      }
    };
  };

  setKernelWorkerHostHooks({
    acquireWorker: acquireRealWorker,
    prepareInit(init, transfer, callerContext) {
      if (disposed) return;
      onWorkerStarted();
      callerContext.detached?.addEventListener('abort', onWorkerEnded, { once: true });
      const bridge = new MessageChannel();
      attachBridgePort(bridge.port1, callerContext);
      init.ownerBridgePort = bridge.port2;
      transfer.push(bridge.port2);
      const mod = getPrecompiledSqliteWasmModule();
      if (mod !== undefined) {
        init.sqliteWasmModule = mod;
      }
      if (sqliteEpochSab) {
        init.sqliteEpochSab = sqliteEpochSab;
      }
    },
  });

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      if (refillTimer !== null) {
        HOST_CLEAR_TIMEOUT(refillTimer);
        refillTimer = null;
      }
      setKernelWorkerHostHooks(null);
      for (const worker of standby.splice(0)) {
        try {
          worker.terminate();
        } catch {
          // ignore
        }
      }
      for (const child of [...allBridgedChildren]) {
        child.alive = false;
        child.cleanup();
        try {
          dispatcher.detach(child.ring);
        } catch {
          // ignore
        }
        try {
          child.worker.terminate();
        } catch {
          // ignore
        }
      }
      allBridgedChildren.clear();
      for (const port of [...openBridgePorts]) {
        try {
          port.onmessage = null;
          port.close();
        } catch {
          // ignore
        }
      }
      openBridgePorts.clear();
    },
  };
}

/**
 * Child-side bridge installer: redirects `makeKernelWorker(...)` in a child
 * Node Worker (e.g. `pnpm-main-worker`) through `ownerBridgePort` so nested
 * `worker_threads` run on owner-pooled Workers with a 1-hop direct owner SAB ring.
 */
export function installChildWorkerBridge(port: MessagePort): void {
  let nextWorkerId = 1;
  const proxies = new Map<
    number,
    {
      dispatch(type: string, ev: MessageEvent): void;
    }
  >();

  port.onmessage = (ev: MessageEvent) => {
    const msg = ev.data as OwnerToBridgeMessage | undefined;
    if (!msg || typeof msg !== 'object') return;
    const proxy = proxies.get(msg.workerId);
    if (!proxy) return;
    if (msg.type === 'bridge:message') {
      proxy.dispatch('message', { data: msg.data } as MessageEvent);
    } else if (msg.type === 'bridge:error') {
      proxy.dispatch('error', {
        message: msg.message,
        filename: msg.filename,
        lineno: msg.lineno,
        preventDefault() {},
      } as unknown as MessageEvent);
    } else if (msg.type === 'bridge:messageerror') {
      proxy.dispatch('messageerror', {} as MessageEvent);
    }
  };

  setKernelWorkerHostHooks({
    acquireWorker(url: string | URL): WorkerLike {
      const workerId = nextWorkerId++;
      const urlStr = String(url);
      let spawned = false;
      let terminated = false;
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();

      proxies.set(workerId, {
        dispatch(type, ev) {
          const set = listeners.get(type);
          if (!set) return;
          for (const fn of [...set]) fn(ev);
        },
      });

      return {
        postMessage(message: unknown, transfer?: ReadonlyArray<Transferable>) {
          if (terminated) return;
          const list = transfer ? [...transfer] : [];
          if (!spawned) {
            spawned = true;
            const created = createSabRing({ payloadCapacity: DEFAULT_PAYLOAD_CAPACITY });
            // spawn-worker.ts always places [stdout, stderr, stdin, ipc, ...spec.transfer]
            // in the init transfer list. Carrying extraTransfer preserves object identity
            // across the double postMessage (child -> owner -> realWorker).
            const extraTransfer = list.slice(4);
            port.postMessage(
              {
                type: 'bridge:spawn',
                workerId,
                url: urlStr,
                init: message as Record<string, unknown>,
                extraTransfer,
                directOwnerRing: created.sab,
                directOwnerRingCapacity: created.ring.payloadCapacity,
              } satisfies BridgeToOwnerMessage,
              list,
            );
          } else {
            port.postMessage(
              {
                type: 'bridge:post',
                workerId,
                message,
                extraTransfer: list,
              } satisfies BridgeToOwnerMessage,
              list,
            );
          }
        },
        terminate() {
          if (terminated) return;
          terminated = true;
          proxies.delete(workerId);
          try {
            port.postMessage({
              type: 'bridge:terminate',
              workerId,
            } satisfies BridgeToOwnerMessage);
          } catch {
            // bridge port closed
          }
        },
        addEventListener(type: string, listener: (ev: MessageEvent) => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(listener);
        },
        removeEventListener(type: string, listener: (ev: MessageEvent) => void) {
          listeners.get(type)?.delete(listener);
        },
      };
    },
  });
}
