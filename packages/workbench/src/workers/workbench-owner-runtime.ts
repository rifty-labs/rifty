import { later } from './maybe-sync.ts';
import {
  type PlaygroundProjectMutationKind,
  createPlaygroundNpmObserver,
  playgroundInitialInstallFinalizer,
} from './playground-package-mutations.ts';
/// <reference lib="webworker" />

import { makeGit, vfsToGitFs } from '@riftydev/git';
import { inheritGuestMaxCpus, installCorsProxy } from '@riftydev/io';
import { getKernelDispatcher } from '@riftydev/kernel';
import { inheritVfsMirrors } from '@riftydev/kernel/internal';
import { loadTwinDelivery } from '@riftydev/npm-client/internal';
import { freeRepositoryTurn } from '@riftydev/shell/child-commands';
import type { FsSync } from '@riftydev/vfs';
import { syncMirror } from '@riftydev/vfs/internal';
import {
  LinkResolvingFsSync,
  countWrites,
  mirrorBuffer,
  mirrorSupported,
  setSyncMirror,
  syncStore,
} from '@riftydev/vfs/internal';
import {
  createStarterBaselineFinalizer,
  ensureStarterInitialCommit,
} from '../glue/git-initial-baseline.ts';
import { NPM_INSTALL } from '../glue/npm-entry.ts';
import { createProxiedRegistryClient } from '../glue/registry-fetch.ts';
import { signalNpm } from '../glue/shell-processes.ts';
import { installSqliteOwner } from '../glue/sqlite-owner.ts';
import { installSqliteWasmSyncProvider } from '../glue/sqlite-wasm-provider.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { serializeWorkbenchOwnerError } from '../workbench/errors.ts';
import {
  type PlaygroundOwnerToPageMessage,
  inspectPlaygroundOwnerToPageMessage,
} from '../workbench/internal/playground-owner-protocol.ts';
import {
  type PageToWorkbenchOwnerMessage,
  type WorkbenchOwnerBootConfig,
  type WorkbenchOwnerToPageMessage,
  inspectPageToWorkbenchOwnerMessage,
  inspectWorkbenchOwnerToPageMessage,
} from '../workbench/owner-protocol.ts';
import type { PlaygroundCatalogSnapshot } from '../workbench/playground.ts';
import { projectStorageSegment } from '../workbench/project-definition.ts';
import {
  type ProjectMaterializer,
  corePackageStatus,
  createProjectMaterializer,
} from '../workbench/project-materialization.ts';
import { DEFAULT_PUBLIC_PROJECT_ROOT, createGuestLayout } from './guest-layout.ts';
import { installNodeWorkerRuntimeConfig } from './node-worker-runtime-config.ts';
import { createNpmInstalls } from './npm-install-route.ts';
import { installOwnerChildCommands } from './owner-child-commands.ts';
import { endWorkbenchOwner } from './owner-end.ts';
import { installProjectEsmTransformStore } from './owner-esm-transform-store.ts';
import { resolveOwnerGitCommitIdentity } from './owner-git-commit-identity.ts';
import { ownerLinkRealm } from './owner-link-realm.ts';
import { createProjectNpm, installProjectNpm, withBash } from './owner-npm-image.ts';
import { createOwnerPackageState } from './owner-package-state.ts';
import { followingOwnerAuthority } from './owner-vfs-authority-view.ts';
import {
  type OwnerVfsAuthority,
  type OwnerVfsAuthorityComposition,
  createOwnerVfsAuthorityComposition,
} from './owner-vfs-authority.ts';
import { recoverOwnerPlaygroundArchiveTransaction } from './playground-archive-integration.ts';
import {
  type PlaygroundProjectAuthority,
  createPlaygroundProjectAuthority,
} from './playground-project-authority.ts';
import { createOwnerPlaygroundSessionTools } from './playground-session-tools-owner.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import {
  createWorkbenchOwnerChildVfsMutationGuard,
  installProjectTwins,
} from './workbench-owner-child-vfs.ts';
import {
  type WorkbenchOwnerProjectRuntime,
  type WorkbenchOwnerProjectRuntimeOutput,
  createWorkbenchOwnerController,
} from './workbench-owner-controller.ts';
import { installWorkbenchOwnerStorageAuthority } from './workbench-owner-storage.ts';
import {
  currentWorkbenchPackageConfig,
  workbenchFirstMaterializationPackageConfig,
  workbenchPackageConfig,
} from './workbench-package-config.ts';
import { createWorkbenchProjectComposition } from './workbench-project-composition.ts';
import { createWorkbenchProjectRuntime } from './workbench-project-runtime.ts';
import {
  createWorkbenchProjectStore,
  hasStoredWorkbenchProject,
} from './workbench-project-store.ts';
import { createWorkbenchProjectVfs } from './workbench-project-vfs.ts';
import type { KernelIpc } from './worker-runtime-globals.ts';

interface Inbox {
  readonly take: () => Promise<unknown>;
  readonly push: (message: unknown) => void;
  readonly drain: () => readonly unknown[];
}

function createInbox(): Inbox {
  const queued: unknown[] = [];
  const waiters: Array<(message: unknown) => void> = [];
  return {
    take: () => {
      const message = queued.shift();
      if (message !== undefined) return Promise.resolve(message);
      return new Promise((resolve) => waiters.push(resolve));
    },
    push(message) {
      const waiter = waiters.shift();
      if (waiter === undefined) queued.push(message);
      else waiter(message);
    },
    drain: () => queued.splice(0),
  };
}

function sendOwnerMessage(ipc: KernelIpc, message: WorkbenchOwnerToPageMessage): void {
  if (ipc.send === undefined) throw new Error('Workbench owner requires fork IPC send support');
  ipc.send(inspectWorkbenchOwnerToPageMessage(message));
}

function sendPlaygroundOwnerMessage(ipc: KernelIpc, message: PlaygroundOwnerToPageMessage): void {
  if (ipc.send === undefined) throw new Error('Workbench owner requires fork IPC send support');
  ipc.send(inspectPlaygroundOwnerToPageMessage(message));
}

function assertCleanDurability(report: Awaited<ReturnType<OwnerVfsAuthority['flush']>>): void {
  if (report === undefined || report.total === 0) return;
  const detail = report.failures
    .map((failure) => `${failure.op} ${failure.path}: ${failure.message}`)
    .join('; ');
  throw new Error(
    `${String(report.total)} unhealed persistence failure(s)${detail ? `: ${detail}` : ''}`,
  );
}

/** Coalescing floor for owner→page durability-progress frames (ADR-0359). */
const DURABILITY_PROGRESS_MIN_INTERVAL_MS = 200;

/**
 * Per-flush O(progress) coalescer (ADR-0359 Consequences): the drain owner
 * emits one snapshot per settled op; this forwards a message only for (a) a
 * CHANGED `persisted` that is (b) the first of the flush, the terminal
 * `persisted === total`, or ≥{@link DURABILITY_PROGRESS_MIN_INTERVAL_MS}
 * after the last forwarded message — so messages scale with drain wall-clock,
 * never op count. Owner-LEVEL channel (ADR-0359 correction 2026-08-16):
 * durability is owner-scoped and the first-open drain predates any project
 * token, so progress never waits for a project runtime to bind. Undeliverable
 * messages are honest drops: progress is advisory; the flush report stays the
 * durability truth.
 */
function createDurabilityProgressForwarder(
  send: (message: WorkbenchOwnerToPageMessage) => void,
  opId?: string,
): (snapshot: { readonly persisted: number; readonly total: number }) => void {
  let lastForwardedAt = 0;
  let lastPersisted = -1;
  return (snapshot) => {
    const now = Date.now();
    if (snapshot.persisted === lastPersisted) return;
    if (
      snapshot.persisted !== snapshot.total &&
      now - lastForwardedAt < DURABILITY_PROGRESS_MIN_INTERVAL_MS
    ) {
      return;
    }
    lastForwardedAt = now;
    lastPersisted = snapshot.persisted;
    try {
      send({
        type: 'workbench:durability-progress',
        ...(opId === undefined ? {} : { opId }),
        persisted: snapshot.persisted,
        total: snapshot.total,
      });
    } catch {
      // Owner ipc unavailable mid-drain (shutdown) — drop; never fail the drain.
    }
  };
}

function playgroundTypeScriptWorkerUrl(config: WorkbenchOwnerBootConfig): string {
  const url = config.deployment.workers.typescript;
  if (url === undefined) {
    throw new Error('Playground session tools require deployment.workers.typescript');
  }
  return url;
}

function withOwnerClose(
  materializer: ProjectMaterializer,
  packageQuiesce: () => Promise<void>,
  authority: OwnerVfsAuthority,
): ProjectMaterializer {
  let closePromise: Promise<void> | null = null;
  return Object.freeze({
    open: (definition: Parameters<ProjectMaterializer['open']>[0]) => materializer.open(definition),
    delete: (id: string) => materializer.delete(id),
    close() {
      if (closePromise !== null) return closePromise;
      closePromise = (async () => {
        const failures: unknown[] = [];
        try {
          await materializer.close();
        } catch (error) {
          failures.push(error);
        }
        try {
          await packageQuiesce();
        } catch (error) {
          failures.push(error);
        }
        try {
          assertCleanDurability(await authority.flush());
        } catch (error) {
          failures.push(error);
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) {
          throw new AggregateError(failures, 'Workbench owner authority close failed');
        }
      })();
      return closePromise;
    },
  });
}

function createCompanionOwnerClose(
  authority: PlaygroundProjectAuthority,
  unsubscribeCatalog: () => void,
  packageQuiesce: () => Promise<void>,
  vfsAuthority: OwnerVfsAuthority,
): () => Promise<void> {
  let closePromise: Promise<void> | null = null;
  return () => {
    if (closePromise !== null) return closePromise;
    closePromise = (async () => {
      const failures: unknown[] = [];
      try {
        unsubscribeCatalog();
      } catch (error) {
        failures.push(error);
      }
      try {
        await authority.close();
      } catch (error) {
        failures.push(error);
      }
      try {
        await packageQuiesce();
      } catch (error) {
        failures.push(error);
      }
      try {
        assertCleanDurability(await vfsAuthority.flush());
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(failures, 'Playground owner authority close failed');
      }
    })();
    return closePromise;
  };
}

function firstMessage(raw: unknown, ipc: KernelIpc): WorkbenchOwnerBootConfig | null {
  let message: PageToWorkbenchOwnerMessage;
  try {
    message = inspectPageToWorkbenchOwnerMessage(raw);
  } catch (error) {
    sendOwnerMessage(ipc, {
      type: 'workbench:failure',
      error: serializeWorkbenchOwnerError(error),
    });
    throw error;
  }
  if (message.type === 'workbench:shutdown') return null;
  if (message.type !== 'workbench:initialize') {
    const error = new TypeError('Workbench owner must be initialized before project operations');
    sendOwnerMessage(ipc, {
      type: 'workbench:failure',
      error: serializeWorkbenchOwnerError(error),
    });
    throw error;
  }
  return message.config;
}

export async function runWorkbenchOwner(ipc: KernelIpc): Promise<void> {
  if (ipc.onMessage === undefined) {
    throw new Error('Workbench owner requires fork IPC receive support');
  }

  const inbox = createInbox();
  let dispatch: (message: unknown) => void = inbox.push;
  ipc.onMessage((message) => dispatch(message));
  const config = firstMessage(await inbox.take(), ipc);
  if (config === null) return;
  // Before any child: each Worker this owner spawns inherits it (ADR-0629).
  inheritGuestMaxCpus(config.maxCpus);

  const storageAuthority = await installWorkbenchOwnerStorageAuthority(config.storage.persistence, {
    namespace: config.storage.namespace,
    proofTimeoutMs: config.deployment.ownerStartupTimeoutMs,
    ioReportTimeoutMs: config.deployment.ioReportTimeoutMs,
  });
  const storage = storageAuthority.snapshot;
  // ADR-0628: the npm image's metadata mirror; made once, before any guest, every Worker inherits it.
  const npmImageMirror = config.npmImageUrl && mirrorSupported() ? mirrorBuffer() : null;
  inheritVfsMirrors(npmImageMirror === null ? [] : [npmImageMirror]);
  countWrites(syncStore());
  // Over the store (ADR-0596): guest-facing views get links unresolved; this realm's view follows.
  const ownerComposition: OwnerVfsAuthorityComposition = createOwnerVfsAuthorityComposition(
    syncStore(),
    { initialRoots: ['/', '/.rifty'] },
  );
  const { authority, appliedMutations, installStampClaims } = ownerComposition;
  let terminalFs: FsSync = authority;
  const { npmImageUrl } = config;
  const npmImageMode = config.npmImageMode ?? 'replace';
  const originalNpm = !!npmImageUrl && npmImageMode === 'replace';
  let activeProjectRoot: string | null = null;
  const publicRoot = config.publicProjectRoot ?? DEFAULT_PUBLIC_PROJECT_ROOT;
  const guestFileSystem = (projectRoot: string) =>
    new ProjectTerminalFsSync(
      terminalFs,
      createGuestLayout(publicRoot, projectRoot, !!npmImageUrl),
    );
  // A link the guest wrote is followed in the active project's guest namespace (ADR-0596 §2).
  const ownerLinks = new LinkResolvingFsSync(authority, {
    realm: ownerLinkRealm(() =>
      activeProjectRoot === null
        ? null
        : createGuestLayout(publicRoot, activeProjectRoot, !!npmImageUrl),
    ),
  });
  setSyncMirror(ownerLinks, { async: new SyncMirrorVfs() });

  installCorsProxy(config.corsProxy); // The terminal's git runs here.
  const registry =
    config.packageAcquisition.mode === 'registry' && config.packageAcquisition.registryOrigin
      ? {
          origin: config.packageAcquisition.registryOrigin,
          base: config.packageAcquisition.registryUrl,
        }
      : undefined;
  const nodeWorkerRuntimeEnv = installNodeWorkerRuntimeConfig({
    ...(npmImageUrl && { npmImageUrl, npmImageMode }),
    kernelWorkerUrl: config.deployment.workers.kernel,
    nodeEntryWorkerUrl: config.deployment.workers.node,
    sqliteWasmUrl: config.deployment.wasm.sqlite,
    ...(registry || config.corsProxy
      ? { httpRegistry: JSON.stringify({ ...registry, corsProxy: config.corsProxy }) }
      : {}),
  });
  installSqliteWasmSyncProvider(config.deployment.wasm.sqlite);

  const acquisition = config.packageAcquisition;
  const ownerVfs = new SyncMirrorVfs();
  const starterInitialOids = new Map<string, string>();
  const amendGeneratedBaseline = createStarterBaselineFinalizer(
    syncMirror(),
    starterInitialOids,
    async () => assertCleanDurability(await authority.flush()),
  );
  let projectOpenOperation: string | undefined;
  let emitPackages: ((output: WorkbenchOwnerProjectRuntimeOutput) => void) | undefined;
  const packageFs = followingOwnerAuthority(authority, ownerLinks); // through the user's links
  const packageState = createOwnerPackageState({
    captureChildAdmission: () => controller.captureChildAdmission(),
    vfs: ownerVfs,
    fsSync: packageFs,
    publicRoot,
    installStampClaims,
    flush: () =>
      authority.flush({
        onProgress: createDurabilityProgressForwarder(
          (message) => sendOwnerMessage(ipc, message),
          projectOpenOperation,
        ),
      }),
    ...(config.playgroundUrlContext === undefined
      ? {
          onPackagesRestored: () => emitPackages?.({ type: 'packages-restored' }),
          onInstallPending: (pending) => emitPackages?.({ type: 'install-pending', pending }),
        }
      : {
          // While another git writes, the baseline stays without the lockfile, for good: a wait here
          // would hold the queue that git's own writes go through.
          finalizeFirstInstall: playgroundInitialInstallFinalizer((root, lockfile) =>
            freeRepositoryTurn(
              { fileSystem: guestFileSystem(root), root: publicRoot },
              () => amendGeneratedBaseline(root, lockfile),
              false,
            ),
          ),
        }),
    nodeWorkerRuntimeEnv,
    log: (line) => globalThis.process.stdout.write(line),
    ...(acquisition.mode === 'snapshot-only'
      ? {}
      : {
          registry: createProxiedRegistryClient({ proxyPrefix: acquisition.registryUrl }),
          ...(acquisition.eddy === undefined
            ? {}
            : {
                resolverUrl: () => acquisition.eddy?.resolverUrl,
                resolverBundleBaseUrl: () => acquisition.eddy?.bundleBaseUrl,
                resolverPin: (templateId: string) => acquisition.eddy?.presetPins[templateId],
              }),
        }),
  });
  let materializer: ProjectMaterializer | undefined;
  let playgroundAuthority: PlaygroundProjectAuthority | undefined;
  let initialPlaygroundCatalog: PlaygroundCatalogSnapshot | undefined;
  let closeAuthority: (() => Promise<void>) | undefined;
  if (config.playgroundUrlContext === undefined) {
    const projectStore = createWorkbenchProjectStore(authority, installStampClaims);
    const coreMaterializer = createProjectMaterializer({
      owner: projectStore,
      acquisition: {
        ensure: async (request) => {
          const project = currentWorkbenchPackageConfig(
            request.definition,
            request.projectRoot,
            packageFs,
          );
          // The opt-in leaves saved projects on ADR-0635's protected restore path.
          const defer =
            !request.saved && acquisition.mode === 'registry' && acquisition.installOnRun;
          return originalNpm || defer
            ? packageState.activateAndEnsure({
                ...project,
                firstMaterialization: { kind: 'install' },
              })
            : packageState.activateAndEnsure(project);
        },
      },
    });
    materializer = withOwnerClose(coreMaterializer, () => packageState.quiesce(), authority);
    closeAuthority = () => (materializer as ProjectMaterializer).close();
  } else {
    playgroundAuthority = await createPlaygroundProjectAuthority({
      authority,
      installStampClaims,
      persistence: config.storage.persistence,
      ...(config.legacyWorkspacePrefix === undefined
        ? {}
        : { legacyWorkspacePrefix: config.legacyWorkspacePrefix }),
      now: () => new Date().toISOString(),
      createStageId: () => globalThis.crypto.randomUUID(),
      acquisition: {
        ensure: (request) =>
          packageState.activateAndEnsure(
            workbenchFirstMaterializationPackageConfig(request, authority),
            request.snapshotAdmission,
          ),
      },
      projectSave: packageState,
      beforeOpenProject: (projectRoot) =>
        recoverOwnerPlaygroundArchiveTransaction({
          projectRoot,
          owner: ownerComposition,
          packages: packageState,
        }),
    });
    let initialReplay = true;
    const unsubscribeCatalog = playgroundAuthority.subscribeCatalog((catalog) => {
      if (initialReplay) {
        initialReplay = false;
        initialPlaygroundCatalog = catalog;
        return;
      }
      sendPlaygroundOwnerMessage(ipc, {
        type: 'workbench:playground-catalog-updated',
        catalog,
      });
    });
    if (initialReplay || initialPlaygroundCatalog === undefined) {
      throw new Error('Playground authority did not replay its initial catalog');
    }
    closeAuthority = createCompanionOwnerClose(
      playgroundAuthority,
      unsubscribeCatalog,
      () => packageState.quiesce(),
      authority,
    );
  }

  let activeProjectVfs: ReturnType<typeof createWorkbenchProjectVfs> | null = null;
  let rejectOwnerLifetime = (error: Error): void => {
    throw error;
  };
  const requireActiveProjectRoot = (): string => {
    if (activeProjectRoot === null) {
      throw new Error('Workbench owner execSync requires an active project');
    }
    return activeProjectRoot;
  };
  getKernelDispatcher().register(
    'twin.catalogue',
    async () => (await loadTwinDelivery()).BROWSER_TWINS,
  );
  const childGuard = createWorkbenchOwnerChildVfsMutationGuard({
    activeProject: () =>
      activeProjectRoot === null || activeProjectVfs === null
        ? null
        : { root: activeProjectRoot, vfs: activeProjectVfs },
  });
  installSqliteOwner(getKernelDispatcher(), () => terminalFs, childGuard);
  installOwnerChildCommands(getKernelDispatcher(), {
    nodeEntryUrl: config.deployment.workers.node,
    nodeWorkerRuntimeEnv,
    roots: () => ({ remoteFsRoot: requireActiveProjectRoot(), publicRoot }),
    reserveAdmission: packageState.reserveChildAdmission,
    npm: config,
    fileSystem: () => terminalFs,
    mutationGuard: childGuard,
    assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
  });

  if (closeAuthority === undefined) {
    throw new Error('Workbench owner close authority was not constructed');
  }
  const companionController =
    config.playgroundUrlContext === undefined || playgroundAuthority === undefined
      ? undefined
      : Object.freeze({
          urlContext: config.playgroundUrlContext,
          authority: playgroundAuthority,
          send: (message: PlaygroundOwnerToPageMessage) => sendPlaygroundOwnerMessage(ipc, message),
        });

  function projectNpm(root: string, url: string) {
    return createProjectNpm({
      authority,
      root,
      url,
      registry:
        acquisition.mode === 'registry'
          ? (acquisition.registryOrigin ?? acquisition.registryUrl)
          : undefined,
      serialize: packageState.prepareNpmImage,
      mirror: npmImageMirror,
      mode: npmImageMode,
    });
  }

  const controller = createWorkbenchOwnerController({
    setProjectOpenOperation: (opId) => {
      projectOpenOperation = opId;
    },
    ...(materializer === undefined ? {} : { materializer }),
    closeAuthority,
    ...(companionController === undefined ? {} : { playground: companionController }),
    send: (message) => sendOwnerMessage(ipc, message),
    async createProject(input) {
      const projectRoot = input.materialized.projectRoot;
      if (activeProjectRoot !== null) {
        throw new Error('Workbench owner already has an active project runtime');
      }
      const npm = npmImageUrl ? projectNpm(projectRoot, npmImageUrl) : undefined;
      activeProjectRoot = projectRoot;
      emitPackages = input.emit;
      const recordMutationNow = input.recordMutationNow;
      const recordMutation =
        recordMutationNow &&
        ((kind: PlaygroundProjectMutationKind, at: number) =>
          later(() => recordMutationNow(kind, at)));
      let runtime: ReturnType<typeof createWorkbenchProjectRuntime>;
      let projectVfs: ReturnType<typeof createWorkbenchProjectVfs>;
      try {
        terminalFs = npm?.fs ?? withBash(authority, projectRoot);
        const composition = await createWorkbenchProjectComposition({
          createVfs: () =>
            createWorkbenchProjectVfs({
              projectRoot,
              publicRoot,
              originalNpm: !!npm,
              authority,
              appliedMutations,
              packageMutations: packageState.mutations,
              durability: storage.durability,
              emit: (frame) => input.emit({ type: 'vfs', frame }),
              ...(input.recordMutationNow === undefined
                ? {}
                : { recordMutationNow: input.recordMutationNow }),
              fatal: (error) => rejectOwnerLifetime(error),
            }),
          createRuntime: (vfs) =>
            createWorkbenchProjectRuntime({
              projectRoot,
              publicRoot,
              packageConfig:
                (input.materialized.acquisition as { kind?: string } | undefined)?.kind === 'saved'
                  ? workbenchPackageConfig(input.definition, projectRoot, {
                      packageJsonBytes: input.definition.files['/package.json'] as Uint8Array,
                    })
                  : currentWorkbenchPackageConfig(input.definition, projectRoot, packageFs),
              authority,
              terminalFs,
              npm,
              packageState,
              installOnRun:
                config.playgroundUrlContext === undefined &&
                !originalNpm &&
                corePackageStatus(input.materialized.acquisition).installPending === true,
              nodeEntryWorkerUrl: config.deployment.workers.node,
              devServerWorkerUrl: config.deployment.workers.devServer,
              previewPrefix: config.deployment.previewPrefix,
              nodeWorkerRuntimeEnv,
              mutationGuard: vfs.mutationGuard,
              publicationBarrier: vfs.publicationBarrier,
              ...(recordMutation === undefined
                ? {}
                : { observeNpmOperation: createPlaygroundNpmObserver(authority, recordMutation) }),
              send(frame) {
                const output: WorkbenchOwnerProjectRuntimeOutput =
                  frame.type === 'pty:preview'
                    ? { type: 'preview', frame }
                    : { type: 'pty', frame };
                input.emit(output);
              },
            }),
        });
        runtime = composition.runtime;
        projectVfs = composition.vfs;
      } catch (error) {
        npm?.close();
        activeProjectRoot = null;
        throw error;
      }
      let playgroundTools:
        | Awaited<ReturnType<typeof createOwnerPlaygroundSessionTools>>
        | undefined;
      if (playgroundAuthority !== undefined) {
        const vfs = ownerVfs;
        try {
          await packageState.mutations.guardedMutation([], async () => {
            starterInitialOids.delete(projectRoot);
            const initialOid = await ensureStarterInitialCommit(syncMirror(), projectRoot);
            if (initialOid !== null) starterInitialOids.set(projectRoot, initialOid);
          });
          const git = makeGit({
            fs: vfsToGitFs(syncMirror()),
            dir: projectRoot,
            assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
          });
          playgroundTools = await createOwnerPlaygroundSessionTools({
            projectRoot,
            publicRoot,
            owner: ownerComposition,
            packages: packageState,
            projectVfs,
            vfs,
            git,
            commitIdentity: () => resolveOwnerGitCommitIdentity(git),
            tsWorkerUrl: playgroundTypeScriptWorkerUrl(config),
            nodeWorkerRuntimeEnv,
            send: (frame) => {
              input.emit({ type: 'playground-tools', frame });
              return undefined;
            },
            fatal: (error) => rejectOwnerLifetime(error),
            ...(recordMutation === undefined ? {} : { recordMutation }),
            log: (line) => globalThis.process.stdout.write(line),
          });
        } catch (error) {
          const outcomes = await Promise.allSettled([runtime.close(), projectVfs.close()]);
          const failures = [error];
          for (const outcome of outcomes) {
            if (outcome.status === 'rejected' && !failures.includes(outcome.reason)) {
              failures.push(outcome.reason);
            }
          }
          npm?.close();
          activeProjectRoot = null;
          if (failures.length === 1) throw failures[0];
          throw new AggregateError(
            failures,
            'Playground project session-tools construction and cleanup failed',
          );
        }
      }
      activeProjectVfs = projectVfs;
      const closeNpm = npm && installProjectNpm(getKernelDispatcher(), npm);
      const installs = createNpmInstalls(runtime.installForProgram, signalNpm);
      getKernelDispatcher().register(NPM_INSTALL, (call, caller) => installs.handle(call, caller));
      const closeTwins = installProjectTwins(
        getKernelDispatcher(),
        projectRoot,
        authority,
        acquisition,
      );
      const closeEsmTransformStore = installProjectEsmTransformStore(getKernelDispatcher());
      return Object.freeze({
        playgroundTools,
        handleFrame(message: Parameters<WorkbenchOwnerProjectRuntime['handleFrame']>[0]) {
          return message.type === 'vfs'
            ? projectVfs.handleFrame(message.frame)
            : runtime.handlePtyFrame(message.frame);
        },
        async close() {
          const failures: unknown[] = [];
          npm?.close();
          closeEsmTransformStore();
          closeNpm?.();
          getKernelDispatcher().unregister(NPM_INSTALL);
          await installs.close();
          await closeTwins();
          if (playgroundTools !== undefined) {
            try {
              await playgroundTools.close();
            } catch (error) {
              failures.push(error);
            }
          }
          try {
            await runtime.close();
          } catch (error) {
            failures.push(error);
          }
          try {
            await projectVfs.close();
          } catch (error) {
            failures.push(error);
          } finally {
            if (activeProjectVfs === projectVfs) activeProjectVfs = null;
            if (activeProjectRoot === projectRoot) {
              activeProjectRoot = null;
              terminalFs = authority;
            }
          }
          if (failures.length === 1) throw failures[0];
          if (failures.length > 1) {
            throw new AggregateError(failures, 'Workbench project runtime and VFS close failed');
          }
        },
      });
    },
  });

  const fatal = new Promise<never>((_resolve, reject) => {
    rejectOwnerLifetime = reject;
    dispatch = (message) => {
      void controller.handle(message).catch(reject);
    };
  });
  const currentKeys =
    initialPlaygroundCatalog === undefined
      ? undefined
      : [
          ...(initialPlaygroundCatalog.scratch === null ? [] : ['scratch']),
          ...initialPlaygroundCatalog.projects.map((project) => projectStorageSegment(project.id)),
        ];
  const storageLayout =
    storageAuthority.layoutSummary !== undefined &&
    !(await hasStoredWorkbenchProject(authority, currentKeys))
      ? storageAuthority.layoutSummary
      : undefined;
  const queued = inbox.drain();
  let shutdownQueued = false;
  for (const message of queued) {
    try {
      shutdownQueued ||= inspectPageToWorkbenchOwnerMessage(message).type === 'workbench:shutdown';
    } catch {
      // Controller owns the exact failure reply.
    }
    dispatch(message);
  }
  if (!shutdownQueued) {
    if (companionController !== undefined) {
      if (initialPlaygroundCatalog === undefined) {
        throw new Error('Playground initial catalog is unavailable at owner readiness');
      }
      sendPlaygroundOwnerMessage(ipc, {
        type: 'workbench:playground-ready',
        catalog: initialPlaygroundCatalog,
      });
    }
    sendOwnerMessage(ipc, {
      type: 'workbench:owner-ready',
      storage,
      ...(storageLayout === undefined ? {} : { storageLayout }),
    });
  }

  // Its end, failed or not, outlives the Workers it just ended (ADR-0548).
  await endWorkbenchOwner(Promise.race([controller.lifetime, fatal]), () =>
    controller.handle({ type: 'workbench:shutdown' }),
  );
}
