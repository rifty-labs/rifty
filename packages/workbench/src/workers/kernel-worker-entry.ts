// ADR-0011 phase 2 + ADR-0039 — entry module for `new Worker(url, { type: 'module' })`
// invocations dispatched by `globalProcessManager.spawnWorker(...)`.
//
// Two setup steps, in this order:
//
//   1. Register runtime-js's `installNodeRuntime` as the kernel pre-entry hook.
//      Before ADR-0039 the kernel installed a Node-shape `process` shim itself;
//      the Node-API now lives in runtime-js and must be wired BEFORE the kernel
//      runs the user entry. Per ADR-0157 `installNodeRuntime` installs ONE
//      spec-seeded mutable `process` AND, gated to Node workers,
//      the rich extras (`Buffer` + nextTick-ordering
//      Promise patch) — so every Node child gets a faithful process by
//      construction, no later swap. It returns only the runtime-selected async
//      readiness the kernel must await before guest entry (ADR-0351).
//   2. Install the kernel `'init'` listener that consumes `WorkerInitMessage`,
//      publishes the `KernelProcessSpec`, calls the pre-entry hook, and runs the
//      entry script.
//
// Order matters, and Vite/Rollup can erase pure side-effect imports when a
// package marks itself side-effect-free. Use explicit bindings and calls so the
// emitted worker chunk cannot collapse to an empty module.
//
// We keep this as a separate, near-empty module so Vite can resolve it via
// `new URL('./kernel-worker-entry.ts', import.meta.url)` and bundle the
// dependencies into a worker chunk.
//
// `installTimerGlobals()` + `installEventLoopKeepalive()` + `installFetchKeepalive()`
// + `installHostAsyncKeepalive()` run at module top-level (universal — every kernel
// worker gets timers + the drain/unhandledrejection trap + the fetch and host-async
// keepalive, regardless of Node-vs-WASI),
// NOT inside the pre-entry hook.
import { registerBuiltins } from '@riftydev/io';
import {
  installWorkerEntry,
  setKernelPreEntryHook,
  setKernelPrewarmHook,
} from '@riftydev/kernel/worker-entry';
import { installTimerGlobals } from '@riftydev/runtime-js/builtins/timers';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import {
  installEventLoopKeepalive,
  installFetchKeepalive,
  installHostAsyncKeepalive,
  installNodeRuntime,
  loadSelectedVmEngine,
} from '@riftydev/runtime-js/internal/worker-realm';
import { DEV_SERVER_CHILD_BOOTSTRAP_PROTOCOL } from './dev-server-child-config.ts';
import { OWNER_BOOTSTRAP, bindOwnerPagePort } from './owner-page-ipc.ts';
import type { NodeEntryPrewarmPayload } from './prepared-module-store.ts';

// Every child realm starts here. The owner, node and dev-server entries it then loads add net and sqlite.
registerBuiltins([
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  vmBuiltins,
  wasiBuiltins,
  zlibBuiltins,
]);

setKernelPreEntryHook((spec) => {
  const protocol = spec.entry.kind === 'url' ? spec.entry.bootstrap?.protocol : undefined;
  if (protocol === OWNER_BOOTSTRAP) bindOwnerPagePort(spec.stdio.ipc);
  const devServer = protocol === DEV_SERVER_CHILD_BOOTSTRAP_PROTOCOL;
  return installNodeRuntime(spec, devServer ? 'node' : undefined);
});

let prewarmedNodeEntry: {
  readonly runNodeEntryBootstrap: () => Promise<void>;
  readonly applyNodeEntryPrewarm: (payload: NodeEntryPrewarmPayload) => void;
} | null = null;

setKernelPrewarmHook(async (rawPayload, isUpdate) => {
  const payload =
    typeof rawPayload === 'object' && rawPayload !== null
      ? (rawPayload as NodeEntryPrewarmPayload)
      : {};
  if (prewarmedNodeEntry === null) {
    // Load node-entry-main + QuickJS WASM in parallel while the virgin Worker is idle.
    const [mod] = await Promise.all([
      import('./node-entry-main.ts'),
      loadSelectedVmEngine()?.catch(() => undefined),
    ]);
    prewarmedNodeEntry = {
      runNodeEntryBootstrap: mod.runNodeEntryBootstrap,
      applyNodeEntryPrewarm: mod.applyNodeEntryPrewarm,
    };
  }
  prewarmedNodeEntry.applyNodeEntryPrewarm(payload);
  if (!isUpdate && payload.nodeEntryUrl) {
    return {
      entryUrl: payload.nodeEntryUrl,
      runEntry: prewarmedNodeEntry.runNodeEntryBootstrap,
    };
  }
});

installTimerGlobals();
installEventLoopKeepalive();
installFetchKeepalive();
installHostAsyncKeepalive();
installWorkerEntry();
