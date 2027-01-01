import {
  type NoCoiCapability,
  type RuntimeController,
  type RuntimeFs,
  type RuntimeOptions,
  spawnRuntime,
} from '@riftydev/runtime-js';
import { detectCapabilities } from '@riftydev/runtime-js/env/capabilities';
import {
  type ToolchainApplySnapshotRequest,
  type ToolchainInstallRequest,
  type ToolchainOpenRequest,
  type ToolchainRunBinRequest,
  type ToolchainRuntimeController,
  type ToolchainRuntimeOptions,
  type ToolchainSnapshotSource,
  type ToolchainStartBinRequest,
  captureRuntimeStartupOptions,
  spawnToolchainRuntime,
} from '@riftydev/runtime-js/internal';
import type { SyncFsBridge } from '@riftydev/service-worker';
import type { CapabilityCheck } from './capabilities.ts';
import {
  type SandboxCapabilityReport,
  toolchainCapabilityReport,
} from './sandbox-capability-report.ts';
import { createSandboxEvents } from './sandbox-events.ts';
import { delegateSandboxFs } from './sandbox-fs.ts';
import { admitModeOptions } from './sandbox-mode-options.ts';
import { createSandboxPreviews } from './sandbox-previews.ts';
import {
  type SandboxProject,
  type SandboxProjectOptions,
  createSandboxProject,
} from './sandbox-project.ts';
import { type SandboxToolchainOptions, sandboxRegistry } from './sandbox-registry.ts';
import {
  flushBeforeRestart,
  markAccounted,
  markCrashed,
  restartBusyError,
} from './sandbox-restart.ts';
import {
  bootServiceWorker,
  connectChildBridge,
  isHardReloaded,
  previewRefusal,
} from './sandbox-service-worker.ts';

/** Which VFS backend booted. */
export type VfsBackend = 'opfs' | 'memory';

export interface VfsBootInfo {
  readonly backend: VfsBackend;
  /** Set only when OPFS init failed and the sandbox fell back to memory. */
  readonly reason?: string;
}

interface CreateSandboxCommonOptions {
  /**
   * Service-worker script URL used for preview/HMR routing. Default `/sw.js`.
   * Must be same-origin and registrable at `serviceWorkerScope` (default `/`).
   */
  readonly serviceWorkerUrl?: string;
  /** Skip service-worker registration (eval-only / headless use). Default false. */
  readonly skipServiceWorker?: boolean;
  /** Sink for fallback and startup storage diagnostics. Default `console`. */
  readonly logger?: Pick<Console, 'warn' | 'error'>;
}

export interface GenericCreateSandboxOptions extends CreateSandboxCommonOptions {
  /** Require COI by default; explicit false admits the generic no-COI baseline. */
  readonly requireCrossOriginIsolation?: boolean;
  /** Bundler-resolved generic `@riftydev/runtime-js/worker` URL. */
  readonly workerUrl: string | URL;
  /** Guests see min(host logical cores, this); default 4 (ADR-0629). Toolchain mode refuses it. */
  readonly maxCpus?: number;
  readonly toolchain?: undefined;
}

export interface ToolchainCreateSandboxOptions extends CreateSandboxCommonOptions {
  /** `node:vm` runs on `host`; `quickjs` opts into the preloaded real realm (ADR-0674). */
  readonly vmEngine?: RuntimeOptions['vmEngine'];
  /** Selected native OPFS root and persistence policy; default preferred/origin root. */
  readonly storage?: ToolchainRuntimeOptions['storage'];
  /** Worker import/preload/handshake budget, initial and restart; default 10000ms. */
  readonly startupTimeoutMs?: number;
  /** Explicit admission for the shared-memory-free tier. */
  readonly requireCrossOriginIsolation: false;
  /**
   * SW registration scope; default `/`. May exclude the page (ADR-0539 amendment):
   * children then need `toolchain.workerUrl` inside it; preview throws unless it
   * holds both the page and `/preview/`.
   */
  readonly serviceWorkerScope?: string;
  readonly toolchain: SandboxToolchainOptions;
}

export type SandboxOpening<T extends Sandbox> = Promise<T> & {
  readonly runtime: Pick<RuntimeController, 'on'>;
};

export type CreateSandboxOptions = GenericCreateSandboxOptions | ToolchainCreateSandboxOptions;

export type {
  SandboxCapabilityFeature,
  SandboxCapabilityReport,
} from './sandbox-capability-report.ts';

export interface SandboxResidentBin {
  readonly port: number;
  readonly previewUrl: string;
}

export interface SandboxStartBinInput extends ToolchainRunBinRequest {
  readonly port: number;
  /** How long the bin has to listen on `port`; default 30000ms. */
  readonly startupTimeoutMs?: number;
}

export type SandboxSnapshotSource = ToolchainSnapshotSource;
export type SandboxApplySnapshotInput = ToolchainApplySnapshotRequest;

export interface SandboxToolchain {
  /** Configured endpoint, not network reachability; per-call install overrides do not connect it. */
  readonly registryConnected: boolean;
  install(input: ToolchainInstallRequest): Promise<void>;
  /** Open saved files without installation admission or acquisition. */
  open(input: ToolchainOpenRequest): Promise<void>;
  /** Explicitly validate/apply the published producer archive; default conflicts reject. */
  applySnapshot(input: SandboxApplySnapshotInput): Promise<void>;
  runBin(input: ToolchainRunBinRequest): Promise<{ readonly exitCode: number }>;
  /** Rejects with `SandboxResidentExitError` if the bin ends before it listens (README). */
  startBin(input: SandboxStartBinInput): Promise<SandboxResidentBin>;
}

export interface SandboxPreviewTarget {
  src: string;
}

export interface SandboxRestartOptions {
  readonly preview: SandboxPreviewTarget;
  readonly beforeStart?: (fs: RuntimeFs) => void | Promise<void>;
}

export interface SandboxRestartReport {
  readonly unflushedWrites: boolean;
  readonly resident: SandboxResidentBin | null;
}

export interface SandboxDisposeReport {
  readonly unflushedWrites: boolean;
}

export interface Sandbox {
  /** Framework-agnostic JS runtime controller (`eval` / `reset` / `on` / …). */
  readonly runtime: RuntimeController;
  /**
   * Worker-owned filesystem RPC surface for AI-agent style file IO. Paths
   * anchor at the VFS root (`/`), not the guest cwd — see `RuntimeFs` TSDoc.
   */
  readonly fs: RuntimeFs;
  /**
   * Which VFS backend booted. Generic mode reports the page-realm probe; toolchain
   * mode reports its one authoritative runtime Worker backend, keeping the last
   * booted report until a restart replacement is ready.
   */
  readonly vfs: VfsBootInfo;
  /** Capability probe taken at boot. */
  readonly capabilities: CapabilityCheck;
  /** Set only when service-worker registration failed (preview unavailable, rest works). */
  readonly swError?: string;
  /**
   * Tear down the runtime worker. Toolchain mode: the sandbox refuses and in-flight calls reject
   * within the call; on OPFS the Worker is let go once its writes are on disk, with `restart()`'s
   * bounds; until then its servers still answer other realms and hold their ports (README).
   * Realm-global state (the VFS backend and the registered service worker) is intentionally left
   * in place — see the realm-scoped note on {@link createSandbox}.
   */
  dispose(): Promise<SandboxDisposeReport>;
}

export interface ToolchainSandbox extends Sandbox {
  project(options: SandboxProjectOptions): SandboxProject;
  readonly toolchain: SandboxToolchain;
  /** Of a live sandbox, as of the read: a Service Worker may take the page over after the opening. */
  readonly capabilityReport: SandboxCapabilityReport;
  restart(options: SandboxRestartOptions): Promise<SandboxRestartReport>;
  /** Replace the Worker without relaunching its resident; host owns the preview element. */
  stopResident(): Promise<SandboxRestartReport>;
}

/**
 * Test injection seam — mirrors the playground `boot.ts` pattern so the boot
 * pipeline is unit-testable without a DOM, Worker, or OPFS. Every field defaults
 * to the real implementation.
 */
export interface SandboxDeps {
  readonly detect?: () => CapabilityCheck;
  readonly initVfs?: () => Promise<VfsBackend>;
  readonly registerSw?: (url: string, scope?: string) => Promise<unknown>;
  readonly spawn?: (opts: RuntimeOptions) => RuntimeController;
  readonly logger?: Pick<Console, 'warn' | 'error'>;
}

export const COI_REQUIRED_MESSAGE =
  'rifty: cross-origin isolation is not active — SharedArrayBuffer and Atomics ' +
  'are unavailable, so sync IPC cannot start. Serve with COOP/COEP headers ' +
  '(Cross-Origin-Opener-Policy: same-origin, Cross-Origin-Embedder-Policy: ' +
  'require-corp or credentialless), or pass requireCrossOriginIsolation: false ' +
  'to bypass this guard.';

/**
 * Boot a rifty sandbox in one call (EPIC B / B2): probe capabilities →
 * (optionally) assert cross-origin isolation → bring up the VFS backend (OPFS,
 * falling back to memory) → (optionally) register the preview service worker →
 * spawn the JS runtime worker. Framework-free: no DOM, no Solid — it returns a
 * live {@link RuntimeController}, the same one the playground drives.
 *
 * Boot order is load-bearing and matches the playground: COI must hold before
 * any SAB-backed IPC, and the VFS surface must exist before the first `fs.*`.
 * Toolchain mode starts its Worker while the service worker registers; after it
 * for a `blob:` `workerUrl` and on a hard-reloaded page. The opening settles after both.
 * Degradations are non-fatal and surfaced on the result — VFS init failure
 * falls back to memory (`vfs.reason`), SW registration failure sets `swError`.
 *
 * **Realm-scoped (v0.1).** Generic mode's page VFS and the service worker are
 * realm-global singletons (ADR-0070 D4). Toolchain mode owns VFS/runtime inside
 * its selected Worker. {@link Sandbox.dispose} tears down only that Worker; the
 * service-worker registration persists. Register your
 * `opening.runtime.on(...)` handler before awaiting to observe boot; events are
 * not replayed. The subscription remains active on the resolved sandbox.
 *
 * @param options - generic or explicit toolchain Worker configuration.
 * @param deps - test-only injection seam; leave empty in production.
 */
export function createSandbox(
  options: ToolchainCreateSandboxOptions,
  deps?: SandboxDeps,
): SandboxOpening<ToolchainSandbox>;
export function createSandbox(
  options: GenericCreateSandboxOptions,
  deps?: SandboxDeps,
): SandboxOpening<Sandbox>;
export function createSandbox(
  options: CreateSandboxOptions,
  deps?: SandboxDeps,
): SandboxOpening<Sandbox | ToolchainSandbox>;
export function createSandbox(
  options: CreateSandboxOptions,
  deps: SandboxDeps = {},
): SandboxOpening<Sandbox | ToolchainSandbox> {
  const events = createSandboxEvents();
  const opening = bootSandbox(options, deps, events).catch((error) => {
    events.clear();
    throw error;
  });
  return Object.defineProperty(opening, 'runtime', {
    value: Object.freeze({ on: events.on }),
    enumerable: true,
  }) as SandboxOpening<Sandbox | ToolchainSandbox>;
}

async function bootSandbox(
  options: CreateSandboxOptions,
  deps: SandboxDeps,
  events: ReturnType<typeof createSandboxEvents>,
): Promise<Sandbox | ToolchainSandbox> {
  const requireCrossOriginIsolation: unknown = options.requireCrossOriginIsolation;
  if (
    (requireCrossOriginIsolation !== undefined ||
      Object.hasOwn(options, 'requireCrossOriginIsolation')) &&
    typeof requireCrossOriginIsolation !== 'boolean'
  ) {
    throw new TypeError(
      'sandbox requireCrossOriginIsolation must be a boolean; use literal false to disable isolation',
    );
  }
  const logger = deps.logger ?? options.logger ?? console;
  const detect = deps.detect ?? detectCapabilities;
  const capabilities = detect();

  const { maxCpus } = admitModeOptions(options);
  if (options.toolchain !== undefined && requireCrossOriginIsolation !== false) {
    throw new TypeError('sandbox toolchain mode requires requireCrossOriginIsolation: false');
  }
  if ((requireCrossOriginIsolation ?? true) && !capabilities.capabilities.crossOriginIsolated) {
    throw new Error(COI_REQUIRED_MESSAGE);
  }

  if (options.toolchain !== undefined) {
    const startup = captureRuntimeStartupOptions({
      vmEngine: options.vmEngine ?? 'host',
      storage: options.storage,
      startupTimeoutMs: options.startupTimeoutMs,
    });
    const workerUrl = String(options.toolchain.workerUrl);
    const registry = sandboxRegistry(options.toolchain);
    const lookup = isHardReloaded(options);
    const hardReloaded = lookup && (await lookup);
    // Both start now: neither needs the other before `toolchainReady`. The opening settles after both.
    const serviceWorker = bootServiceWorker(options, deps.registerSw, logger);
    // Firefox: a `blob:` Worker and its children never reach a Service Worker that came later.
    // Chromium may lose the script of a Worker asked for while a deploy takes the page (ADR-0642).
    if (hardReloaded || workerUrl.startsWith('blob:')) await serviceWorker;
    return bootToolchainSandbox(
      {
        ...startup,
        workerUrl,
        ...registry,
        vmEngine: startup.vmEngine ?? 'host',
        capabilities,
        serviceWorker,
      },
      logger,
      events,
    ).finally(() => serviceWorker);
  }

  const vfs = await bootVfs(
    deps.initVfs ?? (async () => (await import('./default-vfs.ts')).initBackend()),
    logger,
  );
  const { swError } = await bootServiceWorker(options, deps.registerSw, logger);

  const spawn = deps.spawn ?? spawnRuntime;
  const native = spawn({ workerUrl: String(options.workerUrl), ...(maxCpus && { maxCpus }) });
  const detach = native.on(events.emit);
  const dispose = () => {
    detach();
    events.clear();
    native.dispose();
  };
  const runtime = { ...native, on: events.on, dispose };

  return {
    runtime,
    fs: runtime.fs,
    vfs,
    capabilities,
    ...(swError === undefined ? {} : { swError }),
    dispose() {
      runtime.dispose();
      // The page-realm VFS outlives the Worker: nothing to wait for.
      return Promise.resolve({ unflushedWrites: false });
    },
  };
}

function logToolchainStartup(
  runtime: ToolchainRuntimeController,
  logger: Pick<Console, 'warn' | 'error'>,
): () => void {
  return runtime.on((event) => {
    if (event.type === 'stderr') logger.warn(event.chunk);
  });
}

async function bootToolchainSandbox(
  options: ToolchainRuntimeOptions & {
    readonly registryUrl?: string;
    readonly registryOrigin?: string;
    readonly vmEngine: NonNullable<RuntimeOptions['vmEngine']>;
    readonly capabilities: CapabilityCheck;
    readonly serviceWorker: ReturnType<typeof bootServiceWorker>;
  },
  logger: Pick<Console, 'warn' | 'error'>,
  events: ReturnType<typeof createSandboxEvents>,
): Promise<ToolchainSandbox> {
  // Where `startBin` would refuse, there is no URL to tell.
  const onPorts = (ports: readonly number[]): void => {
    if (previewRefusal(sw, childBridge?.routesPreview) === null) previews.show(ports);
  };
  const spawn = () => spawnToolchainRuntime({ ...options, onPorts });
  let current: ToolchainRuntimeController = spawn();
  let childBridge: SyncFsBridge | null = null;
  let childPort: MessagePort | null = null;
  const closeChildBridge = (): void => {
    childBridge?.dispose();
    childBridge = null;
    childPort?.close();
    childPort = null;
  };
  const connectChildren = async (): Promise<void> => {
    closeChildBridge();
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return;
    const channel = new MessageChannel();
    try {
      childBridge = await connectChildBridge(
        (bytes, reply, caller) => channel.port1.postMessage({ bytes, caller }, [reply]),
        sw,
        options.workerUrl,
      );
      childPort = channel.port1;
      current.connectChildProcesses(childBridge.endpoint, channel.port2);
    } catch (error) {
      channel.port1.close();
      channel.port2.close();
      closeChildBridge();
      logger.warn(`[rifty] no-COI children unavailable: ${String(error)}`);
    }
  };
  let vfs: VfsBootInfo;
  // As `vfs`: the last opened Worker's, while a replacement still starts.
  let composed: readonly NoCoiCapability[];
  let sw: Awaited<typeof options.serviceWorker>;
  const detachStartup = logToolchainStartup(current, logger);
  const detachOpening = current.on(events.emit);
  try {
    await current.toolchainReady;
    sw = await options.serviceWorker;
    if (sw.active) await connectChildren();
    if (!current.isReady()) throw new Error('toolchain Worker stopped while the sandbox opened');
    vfs = current.toolchainVfs;
    composed = current.toolchainCapabilities;
    current.installProgram();
  } catch (error) {
    current.dispose();
    throw error;
  } finally {
    detachStartup();
    detachOpening();
  }

  const previews = createSandboxPreviews(`sdk-${crypto.randomUUID()}`, events.emit);
  let detachCurrent: () => void = () => {};
  let pendingWrites = 0;
  let commands = 0;
  let unflushedMarker = false;
  let restarting = false;
  let disposed = false;
  let generation = 0;
  let activation: ReturnType<ToolchainRuntimeController['snapshotToolchainState']> = null;
  let residentRequest = current.snapshotResidentRequest();
  /** By itself: only `restart()` starts it again. */
  let residentEnded = false;
  /** A resident ran in this Worker, and the page has not taken its files: in memory storage nothing
   * vouches for them. */
  let residentUnvouched = false;
  const launchResident = async (input: ToolchainStartBinRequest) => {
    const target = current;
    const before = residentUnvouched;
    residentUnvouched ||= target.isReady();
    try {
      return await target.toolchain.startBin(input);
    } catch (error) {
      // Refused: its program never ran.
      if (target.isReady()) residentUnvouched = before;
      throw error;
    }
  };

  const attachCurrent = (): void => {
    detachCurrent();
    detachCurrent = current.on((event) => {
      if (event.type === 'exit' && event.reason !== 'reset') {
        markCrashed(current);
        residentEnded ||= event.reason === 'exited';
        if (current.residentFilesTaken()) residentUnvouched = false;
        // Nobody vouches for an OPFS Worker that is gone.
        if (pendingWrites > 0 || flushBeforeRestart(current) !== true) unflushedMarker = true;
      }
      if (event.type === 'exit') previews.clear();
      events.emit(event);
    });
  };
  attachCurrent();

  function assertLive(): void {
    if (disposed) throw new Error('Sandbox is disposed');
  }

  function assertOperable(): void {
    assertLive();
    if (restarting) throw restartBusyError();
  }

  async function trackedMutation<T>(operation: () => Promise<T>): Promise<T> {
    pendingWrites += 1;
    try {
      return await operation();
    } catch (error) {
      const effects = (error as { effects?: { applied?: string } } | null)?.effects;
      if (effects !== undefined && effects.applied !== 'no') unflushedMarker = true;
      throw error;
    } finally {
      pendingWrites -= 1;
    }
  }

  async function trackedCommand<T>(operation: () => Promise<T>): Promise<T> {
    commands += 1;
    try {
      return await trackedMutation(operation);
    } finally {
      commands -= 1;
    }
  }

  const fs: RuntimeFs = delegateSandboxFs(() => {
    assertOperable();
    return current.fs;
  }, trackedMutation);

  const runtime: RuntimeController = {
    async eval(code, evalOptions) {
      assertOperable();
      return await current.eval(code, evalOptions);
    },
    fs,
    writeStdin(data) {
      assertOperable();
      current.writeStdin(data);
    },
    async reset() {
      assertOperable();
      return await current.reset();
    },
    // Same disposal; the shared controller type says void (README).
    dispose: () => disposeSandbox(),
    on: events.on,
    writeFile(path, content) {
      assertOperable();
      current.writeFile(path, content);
    },
    isReady: () => !disposed && !restarting && current.isReady(),
  };

  const toolchain: SandboxToolchain = {
    get registryConnected() {
      return options.registryUrl !== undefined;
    },
    async applySnapshot(input) {
      assertOperable();
      await current.toolchain.applySnapshot(input);
    },
    async open(input) {
      assertOperable();
      await current.toolchain.open(input);
    },
    async install(input) {
      assertOperable();
      await current.toolchain.install(input);
    },
    async runBin(input) {
      assertOperable();
      const target = current;
      const ready = target.isReady();
      try {
        return await target.toolchain.runBin(input, async () => {
          if (disposed || restarting || target !== current) return;
          await replaceWorker({ stop: true, forget: false }).catch((error) => {
            letGo(current);
            throw error;
          });
        });
      } catch (error) {
        if (ready && target === current && !target.isReady()) {
          activation = null;
          previews.clear();
        }
        throw error;
      }
    },
    async startBin(input) {
      assertOperable();
      const refusal = previewRefusal(sw, childBridge?.routesPreview);
      if (refusal !== null) throw refusal;
      // Another start in its place, also one that fails.
      if (residentEnded && current.isReady()) residentRequest = null;
      const resident = await launchResident(input);
      assertLive(); // answered in a disposal's tick: no preview after its teardown
      residentRequest = current.snapshotResidentRequest();
      residentEnded = false;
      const mounted = await previews.mount(resident.port);
      assertLive();
      return mounted;
    },
  };
  Object.defineProperty(runtime, 'toolchain', {
    value: toolchain,
    configurable: false,
    enumerable: true,
    writable: false,
  });

  const residentLost = () => residentUnvouched && vfs.backend === 'memory';
  let disposal: Promise<SandboxDisposeReport> | null = null;
  // Once disposed, the disposal alone ends its Worker (it may still be flushing it).
  const letGo = (target: ToolchainRuntimeController) => disposed || target.dispose();
  function disposeSandbox(): Promise<SandboxDisposeReport> {
    if (disposal !== null) return disposal;
    disposed = true;
    const target = current;
    if (pendingWrites > 0 || residentLost()) unflushedMarker = true;
    // Calls settle and refuse now, as before the wait; the Worker runs on for its flush only.
    target.close();
    const flushed = flushBeforeRestart(target);
    const end = (landed: boolean): SandboxDisposeReport => {
      target.dispose();
      return { unflushedWrites: unflushedMarker || !landed };
    };
    disposal = typeof flushed === 'boolean' ? Promise.resolve(end(flushed)) : flushed.then(end);
    // Published first: a caller the teardown ever reached would get this same wait.
    closeChildBridge();
    previews.clear();
    detachCurrent();
    events.clear();
    return disposal;
  }

  async function replaceWorker(
    operation:
      | { restart: SandboxRestartOptions; flush?: true }
      | { readonly stop: true; readonly forget?: false },
  ): Promise<SandboxRestartReport> {
    assertLive();
    if (restarting) throw restartBusyError();
    restarting = true;
    const explicit = 'flush' in operation;
    // At each resumption: once disposed, the disposal owns the Worker, the marker and the report.
    const live = (): void => {
      if (disposed) throw new Error('Sandbox was disposed during restart');
    };
    try {
      let relaunch: SandboxRestartOptions | null = null;
      if ('restart' in operation) {
        const restartOptions = operation.restart;
        if (restartOptions === null || typeof restartOptions !== 'object') {
          throw new TypeError('sandbox restart options must be an object');
        }
        const preview = restartOptions.preview;
        const beforeStart = restartOptions.beforeStart;
        if (preview === null || typeof preview !== 'object' || typeof preview.src !== 'string') {
          throw new TypeError('sandbox restart preview must expose a string src');
        }
        if (beforeStart !== undefined && typeof beforeStart !== 'function') {
          throw new TypeError('sandbox restart beforeStart must be a function');
        }
        relaunch = { preview, beforeStart };
      }
      // restart() and every stop (ADR-0377 corrections 2026-12-24/26); not the project replacement.
      // Beside a command nothing dies (ADR-0697): what else runs may write past the flush, the command
      // over by then or not. Read now: none starts past the call (`assertOperable`).
      const flushes = 'stop' in operation || operation.flush;
      if (flushes && commands > 0) unflushedMarker = true;
      if (residentLost()) unflushedMarker = true;
      const flushed = flushes ? flushBeforeRestart(current) : true;
      const landed = flushed === true || (await flushed);
      live();
      if (!landed) unflushedMarker = true;
      // After the wait: a startBin answered during it is stopped too.
      // `restart()` still knows a server that ended by itself, over a command too.
      if ('stop' in operation && (operation.forget !== false || !residentEnded))
        residentRequest = null;

      try {
        if (pendingWrites > 0) unflushedMarker = true;
        const currentActivation = current.snapshotToolchainState();
        if (currentActivation !== null) activation = currentActivation;
        previews.clear();
        detachCurrent();
        events.emit({ type: 'exit', reason: 'reset' });
        if (pendingWrites > 0) unflushedMarker = true;
        live(); // an exit listener may have disposed
      } finally {
        letGo(current); // the Worker may have ended with its flush: nothing answers any more
        markAccounted(current);
      }
      closeChildBridge();

      current = spawn();
      residentUnvouched = false;
      attachCurrent();
      const detachStartup = logToolchainStartup(current, logger);
      try {
        await current.toolchainReady;
        live();
        if (sw.active) await connectChildren();
        vfs = current.toolchainVfs;
        composed = current.toolchainCapabilities;
        current.installProgram();
      } finally {
        detachStartup();
      }
      if (activation !== null) await current.restoreToolchainState(activation);
      live();
      // The restored controller owns recovery now, including writes from a failing callback.
      activation = null;
      const restored = current;
      await relaunch?.beforeStart?.(delegateSandboxFs(() => restored.fs, trackedMutation));
      live();

      let resident: SandboxResidentBin | null = null;
      if (relaunch !== null && residentRequest !== null && (explicit || !residentEnded)) {
        // The handshake above re-read the SW's parts: a relaunch refuses where startBin would.
        const refusal = previewRefusal(sw, childBridge?.routesPreview);
        if (refusal !== null) throw refusal;
        const started = await launchResident(residentRequest);
        live();
        residentRequest = current.snapshotResidentRequest();
        residentEnded = false;
        resident = await previews.mount(started.port);
        live();
        generation += 1;
        relaunch.preview.src = `${resident.previewUrl}?riftyRestart=${generation}`;
        live(); // a host's src setter may have disposed
      }
      const unflushedWrites = unflushedMarker;
      unflushedMarker = false;
      return { unflushedWrites, resident };
    } finally {
      restarting = false;
    }
  }

  return {
    runtime,
    fs,
    project(projectOptions) {
      assertOperable();
      return createSandboxProject(projectOptions, {
        registryUrl: options.registryUrl,
        npmImageUrl: options.npmImageUrl,
        npmFallback: options.npmFallback,
        registryOrigin: options.registryOrigin,
        current() {
          assertOperable();
          return current;
        },
        mutate: trackedMutation,
        command: trackedCommand,
        recordEffects(effects) {
          if (
            effects.applied !== 'no' &&
            (effects.persistence === 'failed' || effects.persistence === 'unknown')
          )
            unflushedMarker = true;
        },
        async replace(target) {
          if (!disposed && !restarting) {
            if (target !== current) return 'replaced';
            unflushedMarker = true;
            // A dispose() cutting this restart: the disposal still owns the Worker's end.
            await replaceWorker({ restart: { preview: { src: '' } } }).catch((error) => {
              if (!disposed) throw error;
            });
            if (!disposed) return 'replaced';
          }
          letGo(target);
          await disposal; // at a disposed sandbox the command ends with its Worker (Stop's promise)
          return 'terminated';
        },
      });
    },
    get vfs() {
      return vfs;
    },
    capabilities: options.capabilities,
    toolchain,
    get capabilityReport() {
      return toolchainCapabilityReport(sw, childBridge, options.vmEngine, composed);
    },
    ...(sw.swError === undefined ? {} : { swError: sw.swError }),
    restart: (restart) => replaceWorker({ restart, flush: true }),
    stopResident() {
      return replaceWorker({ stop: true });
    },
    dispose: disposeSandbox,
  };
}

/** Resolve the VFS backend, catching init failure and degrading to memory. Never throws. */
async function bootVfs(
  initVfs: () => Promise<VfsBackend>,
  logger: Pick<Console, 'warn'>,
): Promise<VfsBootInfo> {
  try {
    return { backend: await initVfs() };
  } catch (err) {
    const reason = reasonOf(err);
    logger.warn(`[rifty] VFS backend init failed, falling back to memory: ${reason}`);
    return { backend: 'memory', reason };
  }
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
