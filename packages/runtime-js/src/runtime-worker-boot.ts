/// <reference lib="webworker" />
/**
 * The boot of a runtime Worker: storage, then `ready`. What runs a program comes from its entry
 * (`RuntimeProgramSource`): the generic worker takes it at start, the no-COI owner after opening.
 *
 * Boot is async (ADR-0072): a `boot` promise awaits `initializeBackend()` (OPFS when the starter
 * hands it in and the realm supports it, else in-memory), then posts `ready`. The message listener is attached
 * synchronously and each `eval`/`load-fixture` awaits `boot`, so a request posted before
 * readiness is handled once the backend is wired, never dropped. Accepts:
 *   - `eval` (code -> stdout/stderr/result events)
 *   - `load-fixture` (preload files into the active VFS via the sync mirror)
 *   - `ping` (responds with `pong`)
 */

import { inheritGuestMaxCpus, inheritPageMemory } from '@riftydev/io/internal/primitives';
import type { FsSync, PersistFailureReport } from '@riftydev/vfs';
import { initializeBackend, installMemoryFs, syncMirror, syncStore } from '@riftydev/vfs/internal';
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
import { loadSelectedVmEngine, setVmEngineOverride } from './builtins/vm/engine-name.ts';
import {
  isSandboxToolchainRealm,
  isSandboxToolchainResidentTransitionActive,
} from './internal/sandbox-toolchain-realm.ts';
import { composeRuntimeWorkerFs } from './internal/worker-fs-composition.ts';
import { runtimeWorkerOptionsFromName } from './internal/worker-startup-options.ts';
import {
  type EvalRequest,
  type EvalResult,
  type FsResult,
  type HostMessage,
  PROGRAM_DIRS,
  type ToolchainWorkerMessage,
} from './protocol.ts';
import type { RuntimeProgram } from './runtime-program.ts';
import {
  checkedRuntimeFsFlush,
  handleWorkerFsRequest,
  serializeRuntimeError,
} from './worker-fs-rpc.ts';

declare const self: DedicatedWorkerGlobalScope;
/** The realm's own, before the owner makes it tell the page or a program replaces it. */
const endRealm = globalThis.close?.bind(globalThis);

// What the no-COI owner needs before ready, here and not from `./internal`: under code splitting
// that barrel's re-exports put what runs a program in its importer's start graph (ADR-0620).
export {
  installNoCoiChildFsOwner,
  noCoiCallerEnded,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  noCoiSandboxId,
  stopNoCoiChildRequests,
} from './ipc/no-coi-child-transport.ts';
export { validateCommandInput, validateProjectOptions } from './host-project-inputs.ts';
export {
  claimSandboxToolchainResidentTransition,
  releaseSandboxToolchainResidentTransition,
} from './internal/sandbox-toolchain-realm.ts';
export {
  invalidateRuntimeWorkerModules,
  setRuntimeWorkerFsComposition,
} from './internal/worker-fs-composition.ts';
export { PROGRAM_DIRS, SANDBOX_TOOLCHAIN_PROTOCOL } from './protocol.ts';
export { checkedRuntimeFsFlush, handleWorkerFsRequest, serializeRuntimeError };

type RuntimeHostMessage = (HostMessage | { type: 'page-memory' }) & {
  readonly pageMemory?: unknown;
};

/** Where a runtime Worker gets what runs a program. */
export type RuntimeProgramSource =
  /** At start, as the generic worker: Node's globals now, the loader once storage is up. */
  | {
      readonly installGlobals: () => void;
      readonly writeStdin: RuntimeProgram['writeStdin'];
      readonly create: () => RuntimeProgram;
    }
  /**
   * Later, as the no-COI owner: installed after opening or at the first eval or stdin. Its one promise is
   * what those handlers wait on, in arrival order; a rejection fails each eval that needs it.
   */
  | { readonly load: () => Promise<RuntimeProgram> };

/**
 * Boots the runtime in this realm, once; the entry has registered its builtins. `opfs`: the realm's
 * OPFS storage, from whoever starts it; `undefined` when left out (`initializeBackend`).
 */
export function bootRuntimeWorker(
  source: RuntimeProgramSource,
  opfs: OpfsStorage | undefined,
  /** What root fs works on beside a project command; `undefined` when none runs. */
  besideCommand: () => ReturnType<typeof syncMirror> | undefined = () => undefined,
  /** The page's `stop`: this realm's guest dies before its final flush (no-COI owner, ADR-0697);
   * the stop answers at once, what follows it (the flush) waits for that death. */
  stopGuest?: (within: number) => Promise<void>,
): {
  /** Selected backend after the runtime Worker has one authoritative VFS. */
  readonly backend: Promise<'opfs' | 'memory'>;
  readonly storage: Promise<{ backend: 'opfs' | 'memory'; reason: string | undefined }>;
  /** Settles once every eval waiting for the program has had its turn: fs behind one waits. */
  readonly evalTurn: () => Promise<void>;
  /** The host functions before guest setup: a statically importing owner still needs them. */
  readonly host: {
    readonly fetch: typeof fetch;
    readonly setTimeout: typeof setTimeout;
    readonly clearTimeout: typeof clearTimeout;
  };
} {
  const startup = runtimeWorkerOptionsFromName(self.name);
  inheritGuestMaxCpus(startup.maxCpus);
  const selectedVmEngine = startup.vmEngine;
  if (selectedVmEngine !== undefined) setVmEngineOverride(selectedVmEngine);

  const host = {
    fetch: globalThis.fetch,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  if ('installGlobals' in source) source.installGlobals();

  let program: RuntimeProgram | undefined;
  let loading: Promise<RuntimeProgram> | undefined;
  let evalsWaiting = 0;
  /** The guest's death past the page's stop: every fs request after it waits for it. */
  let dead: Promise<void> | undefined;
  const evalTurn = async (): Promise<void> => {
    // The same promise the evals wait on, so theirs come first.
    if (evalsWaiting > 0 && loading !== undefined) await loading.catch(() => {});
  };
  const programNow = (): RuntimeProgram | Promise<RuntimeProgram> => {
    if (program !== undefined) return program;
    if ('installGlobals' in source) throw new Error('runtime Worker program is not ready');
    loading ??= source.load().then((loaded) => {
      program = loaded;
      return loaded;
    });
    return loading;
  };

  // Taken now: a program's realm has no `postMessage` (ADR-0675).
  const post: (msg: ToolchainWorkerMessage) => void = self.postMessage.bind(self);

  // Post a `diagnostic` telemetry snapshot only when it CHANGED since the last
  // post (T15) — keeps the cadence non-spammy. JSON identity is the cheap
  // change-detector for the small dev-only snapshot; the host surfaces it for the
  // playground divergence panel (T16).
  let lastDiagnostic = '';
  function postDiagnosticIfChanged(): void {
    const payload = program?.telemetry() ?? [];
    if (payload.length === 0) return;
    const serialized = JSON.stringify(payload);
    if (serialized === lastDiagnostic) return;
    lastDiagnostic = serialized;
    post({ type: 'diagnostic', payload });
  }

  /** An eval whose program could not load fails as an eval does. */
  function loadFailure(req: EvalRequest, error: unknown): EvalResult {
    const err = error instanceof Error ? error : new Error(String(error));
    post({ type: 'stderr', chunk: `${err.stack ?? `${err.name}: ${err.message}`}\n` });
    return {
      id: req.id,
      ok: false,
      error: { name: err.name, message: err.message, stack: err.stack ?? '' },
    };
  }

  async function flushWorkerFs() {
    const store = syncStore() as { flush?: () => Promise<PersistFailureReport | undefined> };
    return await store.flush?.();
  }

  async function handleEval(req: EvalRequest, ready: RuntimeProgram): Promise<EvalResult> {
    const result = await ready.evaluate(req, post);
    // Drain write-through before replying (ADR-0072). Durability is an fs receipt
    // (`fs.flush()`), never the console result: an unhealed report must not fail an eval.
    await flushWorkerFs();
    return result;
  }

  /** The store itself, before an owner lays its own over it. */
  let storage: { release?(): boolean } | undefined;

  // Async boot (ADR-0072): VFS backend selection (OPFS vs memory) is async, so the
  // loader + REPL bindings (a program taken at start) are built behind `boot`. The message listener attaches
  // SYNCHRONOUSLY (below) so an early `eval`/`load-fixture` is received and handled
  // once `boot` resolves — the playground REPL types without waiting for the
  // '[worker ready]' marker, so an early eval must queue, not vanish. `ready` is
  // posted only after `boot` resolves, so a post-marker write (OPFS round-trip
  // e2e) lands on the wired backend.
  const boot = (async () => {
    let backend: 'opfs' | 'memory';
    let reason: string | undefined;
    try {
      const initialized = await initializeBackend(
        opfs,
        startup.storage ?? (isSandboxToolchainRealm() ? { persistence: 'preferred' } : undefined),
        (event) => post({ type: 'progress', operation: 'boot', ...event }),
        PROGRAM_DIRS,
      );
      backend = initialized.backend;
      storage = syncStore() as FsSync & { release?(): boolean };
      reason = initialized.reason;
      if (initialized.layoutIssue) {
        const message =
          initialized.layoutIssue.kind === 'legacy'
            ? 'The legacy per-file OPFS layout was not restored; old native files remain.'
            : 'Stored OPFS data was corrupt and was not restored.';
        post({ type: 'stderr', chunk: `[rifty] ${message}\n` });
      }
    } catch (err) {
      if (
        (opfs !== undefined && err instanceof opfs.PreloadError) ||
        startup.storage?.persistence === 'required'
      )
        throw err;
      // OPFS init failed for this realm — degrade to in-memory so the runtime still
      // boots (mirrors the playground bootstrap fallback). Persistence is lost but
      // eval keeps working.
      reason = err instanceof Error ? err.message : String(err);
      post({ type: 'stderr', chunk: `[rifty] VFS backend init failed, using memory: ${reason}\n` });
      installMemoryFs();
      backend = 'memory';
    }

    if (backend === 'memory')
      post({ type: 'progress', operation: 'boot', phase: 'storage-admitted' });

    for (const dir of PROGRAM_DIRS) {
      try {
        if (!syncMirror().statSyncOrNull(dir)?.isDirectory) syncMirror().mkdirSync(dir, {});
      } catch {
        // Saved bytes in its place stay the user's: the sandbox opens, so they can be moved.
        post({ type: 'stderr', chunk: `[rifty] ${dir} is not a directory\n` });
      }
    }

    // Preload the QuickJS WASM engine into the boot promise (ADR-0142) so a
    // SYNCHRONOUS `vm.*` sandbox call in evaled code always finds the engine ready
    // (`getQuickJsModuleSync`). Eval awaits `boot`, so an early eval calling
    // `vm.runInNewContext` is safe. On preload failure, log + continue — the
    // `host` engine still works without QuickJS.
    try {
      await loadSelectedVmEngine();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      post({ type: 'stderr', chunk: `[rifty] QuickJS vm engine preload failed: ${reason}\n` });
    }

    composeRuntimeWorkerFs();
    if ('create' in source) program = source.create();
    return { backend, ...(reason === undefined ? {} : { reason }) };
  })();

  self.addEventListener('message', async (event: MessageEvent<RuntimeHostMessage>) => {
    const msg = event.data;
    if (msg.type === 'page-memory' || msg.type === 'eval') inheritPageMemory(msg.pageMemory);
    if (msg.type === 'page-memory') return;
    // `ping` is a liveness probe — answer immediately, no backend needed.
    if (msg.type === 'ping') {
      post({ type: 'pong' });
      return;
    }
    if (msg.type === 'stdin') {
      if ('writeStdin' in source) source.writeStdin(msg.data);
      else {
        const ready = programNow();
        // A program that cannot load fails where it runs; its stdin has no reader.
        if (ready === program) ready.writeStdin(msg.data);
        else
          void Promise.resolve(ready).then(
            (loaded) => loaded.writeStdin(msg.data),
            () => {},
          );
      }
      return;
    }
    // Programmatic `node:vm` engine override (ADR-0142). Synchronous — no backend
    // needed; takes precedence over the `__RIFTY_VM_ENGINE` env in resolveVmEngineName.
    if (msg.type === 'vm-config') {
      setVmEngineOverride(msg.engine);
      return;
    }
    // `eval`/`load-fixture` need the wired backend. Awaiting `boot` lets
    // an eval posted before readiness run against the wired tree instead of being lost.
    await boot;
    // Owned when it arrived: a later op that claims the realm while this waits does not refuse it.
    const owned = isSandboxToolchainResidentTransitionActive();
    await evalTurn();
    const beside = besideCommand();
    const fs = beside ?? syncMirror();
    // The command's `require` keeps what it loaded, as in Node; its end drops the cache.
    const invalidate = () => {
      if (beside === undefined) program?.invalidate();
    };
    switch (msg.type) {
      case 'load-fixture': {
        if (owned && beside === undefined) {
          post({
            type: 'stderr',
            chunk:
              'SandboxToolchainBusyError: runtime fixture cannot enter during owned toolchain operation\n',
          });
          break;
        }
        // Keep the loader alive across editor saves, dropping only the module cache.
        // Route writes through the active mirror (ADR-0072) so saves land on the
        // wired backend, not a dead memory instance (`loadFixture` is optional on
        // FsSync; memory + OPFS both provide it).
        try {
          fs.loadFixture?.(msg.files);
        } catch (error) {
          // Its own answer (the call has none): thrown here, it would end the program that runs.
          post({ type: 'stderr', chunk: `runtime.writeFile: ${String(error)}\n` });
        }
        // No program yet: no module cache to drop.
        invalidate();
        break;
      }
      case 'eval': {
        const now = programNow();
        let ready: RuntimeProgram;
        if (now instanceof Promise) {
          evalsWaiting++;
          try {
            ready = await now;
          } catch (error) {
            post({ type: 'result', result: loadFailure(msg.request, error) });
            break;
          } finally {
            evalsWaiting--;
          }
        } else ready = now;
        if (owned) {
          post({
            type: 'result',
            result: {
              id: msg.request.id,
              ok: false,
              error: {
                name: 'SandboxToolchainBusyError',
                message: 'runtime eval cannot enter during resident launch transition',
              },
            },
          });
          break;
        }
        const result = await handleEval(msg.request, ready);
        post({ type: 'result', result });
        // After an eval that may have recorded a divergence (vm `host` engine) or a
        // NotImplemented hit, surface the snapshot — only when it CHANGED (T15).
        postDiagnosticIfChanged();
        break;
      }
      case 'fs': {
        if (owned && beside === undefined) {
          post({
            type: 'fs-result',
            result: {
              id: msg.request.id,
              ok: false,
              error: {
                name: 'SandboxToolchainBusyError',
                message: 'runtime fs cannot enter during resident launch transition',
              },
            },
          });
          break;
        }
        if (msg.request.op === 'stop') {
          // Beside a command only a liveness answer: it is not waited for, nor killed (ADR-0697).
          if (beside !== undefined) {
            post({ type: 'fs-result', result: { id: msg.request.id, ok: true } });
            break;
          }
          const [result, died] = stopped(msg.request, stopGuest);
          // Told by the flush. Where none follows, it is no unhandled rejection of the program's.
          died?.catch(() => {});
          dead ??= died;
          post({ type: 'fs-result', result });
          break;
        }
        const failed = await dead?.then(
          () => undefined,
          (error: unknown) => ({ error: serializeRuntimeError(error) }),
        );
        const done = await handleWorkerFsRequest(msg.request, {
          fs,
          invalidate,
          flush: flushWorkerFs,
          changes: isSandboxToolchainRealm(),
        });
        // What was written still lands; the answer is the death's error.
        const result: FsResult = failed ? { id: msg.request.id, ok: false, ...failed } : done;
        const last = msg.request.op === 'flush' && msg.request.last === true;
        const freed = last && storage?.release?.() === true;
        post({ type: 'fs-result', result, ...(freed ? { ended: true } : {}) });
        // The program gets no turn with a storage that is no longer its own.
        if (freed) endRealm();
        break;
      }
    }
  });

  void boot.then(
    () => post({ type: 'ready' }),
    (error: unknown) => {
      if (isSandboxToolchainRealm()) {
        post({ type: 'toolchain-terminal', reason: 'closed', error: serializeRuntimeError(error) });
        return;
      }
      // The host's existing Worker error owner rejects handshake and pending calls.
      setTimeout(() => {
        throw error;
      }, 0);
    },
  );

  return {
    backend: boot.then(({ backend }) => backend),
    storage: boot.then(({ backend, reason }) => ({ backend, reason })),
    evalTurn,
    host,
  };
}

function stopped(
  { id, within }: { readonly id: number; readonly within: number },
  stopGuest: ((within: number) => Promise<void>) | undefined,
): [FsResult, Promise<void> | undefined] {
  try {
    if (stopGuest === undefined) throw new Error('this runtime Worker has no guest to stop');
    // Its rejection is the flush's to tell: it then answers that error, unflushed.
    return [{ id, ok: true }, stopGuest(within)];
  } catch (error) {
    return [{ id, ok: false, error: serializeRuntimeError(error) }, undefined];
  }
}
