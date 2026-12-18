import { getKernelHandlers } from '@riftydev/kernel/internal';
import type { CommandContext } from '@riftydev/shell';
import { setSyncMirror } from '@riftydev/vfs/internal';
import type { ParsedNpmInstallRequest } from '../glue/npm-shell-command.ts';
import { TWIN_CACHE_PREFIX, createNoCoiProjectFs } from './no-coi-project-fs.ts';
/// <reference lib="webworker" />

import { NotImplementedError, registerBuiltins } from '@riftydev/io';
import { dispatchToPort, installHttpRegistry, serveCrossRealmPreview } from '@riftydev/net';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type SerializedRuntimeError,
  type ToolchainActivationState,
  type ToolchainCommandResult,
  type ToolchainRequest,
  type ToolchainResult,
  type ToolchainResultValue,
  awaitDrain,
  captureNodeProcessIdentity,
  checkedRuntimeFsFlush,
  claimSandboxToolchainResidentTransition,
  exitNodeProcessNaturally,
  handleWorkerFsRequest,
  installNoCoiChildFsOwner,
  invalidateRuntimeWorkerModules,
  markSharedRealm,
  noCoiNpmImageUrl,
  openCommandStdio,
  releaseSandboxToolchainResidentTransition,
  runNodeEntry,
  serializeRuntimeError,
  setRuntimeWorkerFsComposition,
  takeUnhandledRejection,
  validateCommandInput,
  validateProjectOptions,
} from '@riftydev/runtime-js/internal';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { startRuntimeWorker } from '@riftydev/runtime-js/internal/runtime-worker';
import {
  installEventLoopKeepalive,
  installFetchKeepalive,
  installHostAsyncKeepalive,
} from '@riftydev/runtime-js/internal/worker-realm';
import { dirname, syncMirror } from '@riftydev/vfs';
import { INSTALL_STAMP_BASENAME, readInstallStamp } from '../glue/install-stamp.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { declaredGapCause } from './declared-gap-cause.ts';
import { captureTwinHost, createNoCoiInstallContext } from './no-coi-install-context.ts';
import { openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import { installProjectShell } from './no-coi-project-shell.ts';
import {
  type ToolchainRecoveryState,
  type ToolchainRecoveryTree,
  applyRecoveryLinksAndModes,
  readRecoveryTree,
} from './no-coi-recovery-tree.ts';
import type { createTwinPreparation } from './no-coi-twin-preparation.ts';
import { startResidentNodeEntry } from './resident-node-entry.ts';

declare const self: DedicatedWorkerGlobalScope;
registerBuiltins([
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  vmBuiltins,
  wasiBuiltins,
  netBuiltins,
]);
const runtimeWorker = startRuntimeWorker();
let httpRegistry: string | undefined;
installNoCoiChildFsOwner(
  self,
  (config) => {
    installHttpRegistry(config);
    httpRegistry = config;
  },
  () => activeCommand?.allowedCommands,
);
const twinHost = captureTwinHost(runtimeWorker.host);
let twins: ReturnType<typeof createTwinPreparation> | undefined;
async function ownerTwins() {
  if (twins) return twins;
  const { createTwinPreparation } = await import('./no-coi-twin-preparation.ts');
  twins ??= createTwinPreparation(
    syncMirror(),
    installContext.fs,
    TWIN_CACHE_PREFIX,
    () => installContext.fs.flush(),
    () => httpRegistry,
    twinHost,
  );
  return twins;
}

getKernelHandlers().register('twin.prepare', async (request, caller) =>
  (twins ?? (await ownerTwins())).child(request, caller),
);
installEventLoopKeepalive();
// ADR-0594 §7: this realm outlives its runs; a pending import holds the loop, as on main.
markSharedRealm();
installProjectShell();
const closeToolchainWorker = installToolchainCloseSignal();

let runtimeBackend: 'opfs' | 'memory' | null = null;
let installContext: ReturnType<typeof createNoCoiInstallContext>;
let projectContext: ReturnType<typeof createNoCoiProjectFs>;
let activationCwd: string | null = null;
let activationBindings: ToolchainActivationState['bindings'] = [];
// A failed run or flush keeps the live mirror until a command or runBin can hand it off.
const retirement = { afterFlush: false };
let activeCommand: {
  id: number;
  controller: AbortController;
  allowedCommands?: readonly string[];
} | null = null;
setRuntimeWorkerFsComposition(() => {
  installContext = createNoCoiInstallContext();
  projectContext = createNoCoiProjectFs(installContext.fs);
  setSyncMirror(projectContext.fs, { async: new SyncMirrorVfs() });
});

// One link view for the lifetime of an opted-in sandbox, including before first mount.
function projectFs() {
  return noCoiNpmImageUrl() === undefined ? projectContext.fs : syncMirror();
}

function installationSlug(registryUrl: string): string {
  return JSON.stringify(['rifty.no-coi-install/v1', registryUrl]);
}

function post(message: ToolchainResult): void {
  self.postMessage({ type: 'toolchain-result', result: message });
}

const flushProject: typeof installContext.fs.flush = (options) => projectContext.fs.flush(options);
async function flushMirror(): Promise<void> {
  await checkedRuntimeFsFlush(flushProject);
}

function snapshotFiles(): ToolchainRecoveryTree {
  // A dirent names a link; the walk records it, never follows it (ADR-0596).
  return readRecoveryTree(installContext.fs, installContext.readRecoveryFile);
}

function activationSnapshot(
  cwd: string,
  bindings: ToolchainActivationState['bindings'],
): ToolchainRecoveryState {
  if (runtimeBackend === null) throw new Error('toolchain VFS backend is not ready');
  activationCwd = cwd;
  activationBindings = bindings;
  return Object.freeze({ cwd, bindings, vfsBackend: runtimeBackend, ...snapshotFiles() });
}

async function installManifest(
  input: Extract<ToolchainRequest, { op: 'install' }>['input'],
  npm?: { readonly request: ParsedNpmInstallRequest; readonly context: CommandContext },
) {
  // One wait for both, before the first write: a chunk that fails to load leaves nothing behind.
  const [{ installToolchainPackages }, { installerVfs, stamps }] = await Promise.all([
    import('./no-coi-toolchain-install.ts'),
    installContext.installClaims(),
  ]);
  const identity = {
    root: input.cwd,
    slug: installationSlug(input.registryUrl),
    packageJsonText: new TextDecoder().decode(
      syncMirror().readFileBytesSync(`${input.cwd}/package.json`),
    ),
  };
  const flush = flushProject;
  // Policy precedes privileged claim writes; actual installer IO uses the same owner.
  const parts = input.cwd.split('/');
  const ancestors = parts.flatMap((part, index) =>
    index > 0 && part === 'node_modules' ? [parts.slice(0, index).join('/') || '/'] : [],
  );
  for (const root of [...ancestors, input.cwd])
    projectContext.assertWritable(`${root}/node_modules/${INSTALL_STAMP_BASENAME}`);
  projectContext.assertWritable(`${input.cwd}/package-lock.json`);
  if (npm && npm.request.packageSpecs.length > 0)
    projectContext.assertWritable(`${input.cwd}/package.json`);
  // ADR-0307: nested installation is an installer event in each ancestor tree.
  for (const root of ancestors) {
    const prior = await readInstallStamp(new SyncMirrorVfs(), root);
    if (prior === null) continue;
    const ancestorClaim = await stamps.demote({ root, slug: prior.slug }, { flush });
    await stamps.prepareTreeMutation(ancestorClaim);
  }
  const claim = await stamps.demote(identity, { flush });
  await stamps.prepareTreeMutation(claim);
  const result = await installToolchainPackages(input, installerVfs, npm);
  if (result.packageJsonText !== undefined) identity.packageJsonText = result.packageJsonText;
  await flushMirror();
  const promotion = await stamps.promote(identity, {
    epoch: claim.epoch,
    packages: result.packages,
    flush,
  });
  if (promotion.status !== 'trusted') {
    throw new Error(`installation persistence proof refused: ${JSON.stringify(promotion)}`);
  }
  await flushMirror();
  return activationSnapshot(input.cwd, result.bindings);
}

async function openInstallation(input: Extract<ToolchainRequest, { op: 'open' }>['input']) {
  const { prepareSavedToolchain } = await import('./no-coi-toolchain-install.ts');
  const bindings = await prepareSavedToolchain(input.cwd);
  return activationSnapshot(input.cwd, bindings);
}

async function applySnapshot(
  input: Extract<ToolchainRequest, { op: 'apply-snapshot' }>['input'],
  id: number,
) {
  projectContext.assertWritable(input.cwd);
  const { applyNoCoiSnapshot } = await import('./no-coi-snapshot-application.ts');
  const bindings = await applyNoCoiSnapshot(input, {
    fs: installContext.applicationFs,
    flush: (onProgress) => flushProject({ onProgress }),
    onProgress: (progress) =>
      self.postMessage({ type: 'progress', operation: 'snapshot', id, ...progress }),
  });
  return activationSnapshot(input.cwd, bindings);
}

interface ProcessExitSignal {
  readonly code?: unknown;
  readonly exitCode?: unknown;
}

function processExitCode(error: unknown): number | null {
  const signal = error as ProcessExitSignal;
  return signal?.code === 'RIFTY_PROCESS_EXIT' && typeof signal.exitCode === 'number'
    ? signal.exitCode
    : null;
}

async function runInstalledBin(
  input: Extract<ToolchainRequest, { op: 'run-bin' }>['input'],
): Promise<ToolchainResultValue> {
  const { prepareSavedToolchain } = await import('./no-coi-toolchain-install.ts');
  await prepareSavedToolchain(input.cwd);
  const twinSubstitution = await (await ownerTwins()).launch(input.cwd, input.binPath);
  const restoreIdentity = captureNodeProcessIdentity(riftyProcess);
  let invocation: ReturnType<typeof openNoCoiInvocationScope> | undefined;
  let exitCode = 0;
  try {
    // A failed bin can leave slots locked. Keep those values until a bin can flush.
    const writable = (name: 'stdout' | 'stderr' | 'env' | 'execArgv') =>
      Object.getOwnPropertyDescriptor(riftyProcess, name)?.writable;
    openCommandStdio('host', (['stdout', 'stderr'] as const).filter(writable));
    if (writable('env')) riftyProcess.env = { ...riftyProcess.env };
    if (writable('execArgv')) riftyProcess.execArgv = [];
    riftyProcess.argv = ['node', input.binPath, ...input.args];
    resetNodeProcessExit(riftyProcess);
    setProcessCwd(input.cwd);
    invocation = openNoCoiInvocationScope();
    // ADR-0594 §7: this realm keeps main's sequential drain (the entry's evaluation first).
    await runNodeEntry({
      vfs: syncMirror(),
      entryPath: input.binPath,
      cwd: input.cwd,
      bin: true,
      twinSubstitution,
    });
    await awaitDrain({ capMs: 600_000 });
    // Natural exit (ADR-0445 rule 6): `'exit'` once, then `exitCode ?? 0`; it throws its signal.
    exitNodeProcessNaturally(riftyProcess);
  } catch (error) {
    if (!invocation) throw error;
    const pendingRejection = takeUnhandledRejection();
    const failure = pendingRejection === null ? error : pendingRejection.reason;
    // A runtime fatal exit keeps its error as `cause` (ADR-0445): a declared gap
    // stays the named throw; a guest-owned exit carries none.
    const gap = declaredGapCause(failure);
    if (gap !== null) throw gap;
    const signalled = processExitCode(failure);
    if (signalled === null) throw failure;
    exitCode = signalled;
  } finally {
    try {
      invocation?.end();
      await twins?.cancel();
    } finally {
      const restored = restoreIdentity();
      // Only a lost ADR-0601 identity discards a failed run's live mirror.
      mustTerminate = restored.identityLost;
      retirement.afterFlush ||= restored.retire;
    }
  }
  await flushMirror();
  if (!retirement.afterFlush) return { exitCode };
  mustTerminate = true;
  return {
    exitCode,
    retire: true,
    activationState: activationSnapshot(activationCwd ?? input.cwd, activationBindings),
  };
}

let residentPort: number | null = null;

async function startInstalledBin(
  input: Extract<ToolchainRequest, { op: 'start-bin' }>['input'],
): Promise<{ readonly port: number }> {
  if (residentPort !== null) {
    const error = new Error(`resident bin already owns port ${residentPort}`);
    error.name = 'SandboxResidentToolBusyError';
    throw error;
  }
  if (!claimSandboxToolchainResidentTransition()) {
    const error = new Error('resident launch transition is already active');
    error.name = 'SandboxToolchainBusyError';
    throw error;
  }
  try {
    const { prepareSavedToolchain } = await import('./no-coi-toolchain-install.ts');
    await prepareSavedToolchain(input.cwd);
    const started = await startResidentNodeEntry({
      vfs: syncMirror(),
      entryPath: input.binPath,
      cwd: input.cwd,
      args: input.args,
      requestedPort: input.port,
      twinSubstitution: await (await ownerTwins()).launch(input.cwd, input.binPath),
    });
    residentPort = started.port;
    serveCrossRealmPreview(started.port, (request) => dispatchToPort(started.port, request));
    void started.completion.catch((error: unknown) => {
      queueMicrotask(() => {
        throw error;
      });
    });
    return { port: started.port };
  } finally {
    releaseSandboxToolchainResidentTransition();
  }
}

async function restoreActivation(state: ToolchainRecoveryState): Promise<void> {
  activationCwd = state.cwd;
  activationBindings = state.bindings;
  if (runtimeBackend === null) throw new Error('toolchain VFS backend is not ready');
  const { prepareSavedToolchain } = await import('./no-coi-toolchain-install.ts');
  if (runtimeBackend === 'memory' || runtimeBackend !== state.vfsBackend) {
    // The trusted recovery image includes the owner's read-only twin cache.
    const fs = installContext.fs;
    const suffix = `/node_modules/${INSTALL_STAMP_BASENAME}`;
    const claims = state.files.filter((file) => file.path.endsWith(suffix));
    // A retained host snapshot owns these claims. Revoke old disk markers
    // before replacement; publish them only after all ordinary bytes persist.
    for (const file of claims)
      installContext.claims.remove(file.path.slice(0, -suffix.length) || '/');
    await flushMirror();
    for (const path of state.directories ?? []) fs.mkdirSync(path, { recursive: true });
    for (const file of state.files) {
      if (file.path.endsWith(suffix)) continue;
      fs.mkdirSync(dirname(file.path), { recursive: true });
      fs.writeFileSync(file.path, file.data);
    }
    applyRecoveryLinksAndModes(fs, state);
    await flushMirror();
    await installContext.fs.fence();
    for (const file of claims) {
      installContext.claims.write(file.path.slice(0, -suffix.length) || '/', file.data, {
        mkdirTree: true,
      });
    }
    await flushMirror();
  }
  // TODO(backlog: distribution/no-coi-activation-bindings-shrink): state.bindings is unused here.
  await prepareSavedToolchain(state.cwd);
}

async function dispatch(request: ToolchainRequest): Promise<ToolchainResultValue | undefined> {
  if (
    residentPort !== null &&
    (request.op === 'install' ||
      request.op === 'open' ||
      request.op === 'apply-snapshot' ||
      request.op === 'run-bin' ||
      request.op === 'command' ||
      request.op === 'project-fs')
  ) {
    throw new NotImplementedError(
      'sandbox.toolchain.resident-concurrency',
      'install/open/runBin while a resident bin is active is not supported',
    );
  }
  if (request.op === 'project-fs') {
    const project = validateProjectOptions(request.input.project);
    const release = projectContext.activate(project);
    if (!claimSandboxToolchainResidentTransition()) {
      release();
      throw new Error('toolchain realm is already owned');
    }
    try {
      const fsResult = await handleWorkerFsRequest(request.input.request, {
        fs: projectFs(),
        invalidate: invalidateRuntimeWorkerModules,
        flush: flushProject,
      });
      return { fsResult };
    } finally {
      release();
      releaseSandboxToolchainResidentTransition();
    }
  }
  if (request.op === 'command') {
    const input = validateCommandInput(request.input);
    const release = projectContext.activate(input.project);
    if (!claimSandboxToolchainResidentTransition()) {
      release();
      throw new Error('toolchain realm is already owned');
    }
    const controller = new AbortController();
    const imageUrl = noCoiNpmImageUrl();
    activeCommand = {
      id: request.id,
      controller,
      allowedCommands: imageUrl === undefined ? undefined : input.project.allowedCommands,
    };
    self.postMessage({ type: 'toolchain-command-started', id: request.id });
    let command: ToolchainCommandResult;
    let unsettled = false;
    try {
      if (imageUrl !== undefined && !projectContext.imageMounted) {
        const { fetchNpmImage, npmMount, assertFreshSandbox } = await import('./npm-image.ts');
        assertFreshSandbox(installContext.fs);
        const image = await fetchNpmImage(imageUrl, controller.signal);
        projectContext.mount(npmMount(installContext.fs, image));
      }
      const { runNoCoiProjectCommand } = await import('./no-coi-project-command.ts');
      command = await runNoCoiProjectCommand(input, controller.signal, {
        fs: projectFs(),
        externalNpm: imageUrl !== undefined,
        retirement,
        async prepareTwins(cwd, entry) {
          const owner = await ownerTwins();
          if (!controller.signal.aborted) return owner.launch(cwd, entry);
        },
        cancelTwins: async () => twins?.cancel(),
        onOutput(chunk, stream) {
          self.postMessage({ type: 'toolchain-command-output', id: request.id, chunk, stream });
        },
        flush: () => checkedRuntimeFsFlush(flushProject),
        effects: projectContext.effects,
        async install(args, context) {
          const { parseNpmInstallRequest } = await import('../glue/npm-shell-command.ts');
          const parsed = parseNpmInstallRequest(args);
          if (parsed.status === 'rejected') {
            context.stderr.write(parsed.message);
            return 1;
          }
          if (input.registryUrl === undefined)
            throw Object.assign(
              new Error(
                'No registry is connected to this sandbox; configure toolchain.registryUrl to run npm install',
              ),
              { name: 'SandboxRegistryMissingError' },
            );
          context.signal?.throwIfAborted();
          await installManifest(
            { cwd: context.cwd, registryUrl: input.registryUrl },
            { request: parsed.request, context },
          );
          return 0;
        },
      });
      if (command.requiresTermination) {
        unsettled = true;
        mustTerminate = true;
        // A retired realm finished its command: its flushed state stands for the next realm.
        if (command.retire !== true) return { command };
      } else invalidateRuntimeWorkerModules();
      const state =
        command.effects.persistence === 'failed'
          ? undefined
          : activationSnapshot(activationCwd ?? input.project.root, activationBindings);
      return { command, ...(state === undefined ? {} : { activationState: state }) };
    } finally {
      if (!unsettled) {
        activeCommand = null;
        release();
        releaseSandboxToolchainResidentTransition();
      }
    }
  }
  if (request.op === 'apply-snapshot')
    return { activationState: await applySnapshot(request.input, request.id) };
  if (request.op === 'open') return { activationState: await openInstallation(request.input) };
  if (request.op === 'install') {
    if (noCoiNpmImageUrl() !== undefined)
      throw new Error(
        'toolchain.install uses npm-client and cannot be mixed with original npm. Run npm install in the project.',
      );
    return { activationState: await installManifest(request.input) };
  }
  if (request.op === 'run-bin') return await runInstalledBin(request.input);
  if (request.op === 'start-bin') return await startInstalledBin(request.input);
  await restoreActivation(request.input);
  return undefined;
}

let busy = false;
let mustTerminate = false;
self.addEventListener('message', (event: MessageEvent<{ type?: unknown; request?: unknown }>) => {
  if (event.data?.type === 'toolchain-command-stop') {
    if (activeCommand !== null && activeCommand.id === (event.data as { id?: unknown }).id)
      activeCommand.controller.abort();
    return;
  }
  if (event.data?.type !== 'toolchain') return;
  const request = event.data.request as ToolchainRequest;
  if (busy) {
    const error = new Error('another sandbox toolchain operation is already active');
    error.name = 'SandboxToolchainBusyError';
    post({ id: request.id, ok: false, error: serializeRuntimeError(error) });
    return;
  }
  busy = true;
  void dispatch(request)
    .then(
      (value) => post({ id: request.id, ok: true, ...(value === undefined ? {} : { value }) }),
      (error: unknown) => {
        if (request.op === 'start-bin' && residentPort === null) {
          closeToolchainWorker(serializeRuntimeError(error));
        } else
          post({
            id: request.id,
            ok: false,
            error: serializeRuntimeError(error),
            ...(request.op === 'run-bin' && mustTerminate
              ? { requiresTermination: true as const }
              : {}),
          });
      },
    )
    .finally(() => {
      if (!mustTerminate) busy = false;
    });
});

void runtimeWorker.storage.then(({ backend: vfsBackend, reason }) => {
  runtimeBackend = vfsBackend;
  installFetchKeepalive();
  installHostAsyncKeepalive();
  self.postMessage({
    type: 'toolchain-ready',
    protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
    vfsBackend,
    ...(reason === undefined ? {} : { vfsReason: reason }),
  });
});

function installToolchainCloseSignal() {
  const nativeClose = self.close.bind(self);
  let signalled = false;
  const close = (error?: SerializedRuntimeError): void => {
    if (!signalled) {
      signalled = true;
      self.postMessage({
        type: 'toolchain-terminal',
        reason: 'closed',
        ...(error === undefined ? {} : { error }),
      });
    }
    nativeClose();
  };
  Object.defineProperty(self, 'close', {
    configurable: true,
    enumerable: false,
    writable: false,
    value: () => close(),
  });
  return close;
}
