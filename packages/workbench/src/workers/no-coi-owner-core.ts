import { getKernelHandlers } from '@riftydev/kernel/internal/rpc';
import { dirname, linkView, setSyncMirror, syncMirror } from '@riftydev/vfs/internal';
import { NPM_INSTALL, NPM_MOUNT } from '../glue/npm-entry.ts';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';
import type { NoCoiCommandInstall, NoCoiCommandInstalls } from './no-coi-command-installs.ts';
import { TWIN_CACHE_PREFIX, createNoCoiProjectFs } from './no-coi-project-fs.ts';
/// <reference lib="webworker" />

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type {
  ToolchainActivationState,
  ToolchainCommandResult,
  ToolchainRequest,
  ToolchainResult,
  ToolchainResultValue,
} from '@riftydev/runtime-js/internal';
// Not `./internal`: its barrel would put what runs a program in the start graph (ADR-0620).
import {
  PROGRAM_DIRS,
  SANDBOX_TOOLCHAIN_PROTOCOL,
  bootRuntimeWorker,
  checkedRuntimeFsFlush,
  claimSandboxToolchainResidentTransition,
  handleWorkerFsRequest,
  installNoCoiChildFsOwner,
  invalidateRuntimeWorkerModules,
  noCoiCallerEnded,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  releaseSandboxToolchainResidentTransition,
  serializeRuntimeError,
  setRuntimeWorkerFsComposition,
  validateCommandInput,
  validateProjectOptions,
} from '@riftydev/runtime-js/internal/runtime-worker-boot';
import { INSTALL_STAMP_BASENAME, readInstallStamp } from '../glue/install-stamp.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { captureTwinHost, createNoCoiInstallContext } from './no-coi-install-context.ts';
import { installToolchainCloseSignal } from './no-coi-owner-close.ts';
import {
  type NoCoiOwnerComposition,
  type NoCoiTwins,
  compositionError,
  mismatch,
  programLoadError,
  refusal,
} from './no-coi-owner-composition.ts';
import { ownGuest, stopOwner, toPage } from './no-coi-owner-stop.ts';
import type { NoCoiOwnerProgram } from './no-coi-program-core.ts';
import {
  type ToolchainRecoveryState,
  type ToolchainRecoveryTree,
  applyRecoveryLinksAndModes,
  applyRecoveryTimes,
  readRecoveryTree,
} from './no-coi-recovery-tree.ts';
import type { NoCoiChildModule } from './no-coi-worker.ts';

declare const self: DedicatedWorkerGlobalScope;

/** Taken at load: a program's realm has no `postMessage` (ADR-0675). */
const send: (message: unknown) => void = self.postMessage.bind(self);

let composition: NoCoiOwnerComposition;

let opened!: () => void;
const afterOpening = new Promise<void>((resolve) => {
  opened = resolve;
});
let armDeadline!: (withinMs: number) => void;
// The host's: Node's globals replace this realm's timers when it installs.
const hostSetTimeout = globalThis.setTimeout;
const hostClearTimeout = globalThis.clearTimeout;
const hostQueueMicrotask = globalThis.queueMicrotask.bind(globalThis);
/** The startup deadline binds it still, as on main where ready waited for all of it. */
const deadline = new Promise<number>((resolve) => {
  armDeadline = resolve;
}).then(
  (withinMs) =>
    new Promise<never>((_, reject) => {
      hostSetTimeout(
        () => reject(programLoadError(new Error("not within the sandbox's startupTimeoutMs"))),
        withinMs,
      );
    }),
);
deadline.catch(() => {});
/**
 * Installed once opening is done and it landed. Every handler that needs it waits on this one
 * promise, so what arrived first goes first. Every other toolchain operation waits for it to land
 * or fail: Node's globals never change under a running one.
 */
let installed: Promise<NoCoiOwnerProgram>;
let program: Promise<NoCoiOwnerProgram>;
// Its failure is each program's to report; nothing ran, so it never closes the Worker.
let programFailure: unknown;

function fetchProgram(loadChild: () => Promise<NoCoiChildModule>): void {
  // Fetched from the start, beside opening; ready never waits for it (ADR-0620). The child's
  // module too, or the first child waits for the network; if it fails, that child reports it.
  const fetched = Promise.all([composition.program(), loadChild().catch(() => null)]).then(
    ([module, child]) => {
      // Both realms' parts against the list, before anything installs: a mismatch fails every program.
      const found = module.check(composition.capabilities, module.list, child);
      if (found) throw mismatch(...found);
      return module;
    },
    (cause: unknown) => {
      throw programLoadError(cause);
    },
  );
  installed = Promise.race([fetched, deadline]).then(async (module) => {
    await afterOpening;
    const ready = module.install(module.list);
    ready.net?.tellPorts((ports) => toPage({ type: 'toolchain-ports', ports }));
    return ownGuest(ready);
  });
  program = installed.then(async (ready) => {
    // A failed engine fails the `vm` call that needs it, not every program (as boot did).
    const engine = ready.vmEngine?.catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      send({
        type: 'stderr',
        chunk: `[rifty] QuickJS vm engine preload failed: ${reason}\n`,
      });
    });
    await Promise.race([Promise.all([engine, ready.net?.realmHeld()]), deadline]);
    return ready;
  });
  program.catch((error: unknown) => {
    programFailure = error;
  });
}

/** A chunk a program op needs, asked for now: its fetch runs beside the runner's, not after it. */
function early<T>(chunk: Promise<T>): Promise<T> {
  chunk.catch(() => {}); // Awaited after the runner: the runner's failure is the one to report.
  return chunk;
}

/** The first program that needs it installs it, if the host has not said opening is done. */
function ownerProgram(): Promise<NoCoiOwnerProgram> {
  opened();
  return program;
}

let runtimeWorker: ReturnType<typeof bootRuntimeWorker>;
let httpRegistry: string | undefined;
let twinHost: ReturnType<typeof captureTwinHost>;
let twins: NoCoiTwins | undefined;
async function ownerTwins() {
  if (twins) return twins;
  const { createTwinPreparation } = await composition.twins();
  twins ??= createTwinPreparation(
    syncMirror(),
    installContext.fs,
    TWIN_CACHE_PREFIX,
    () => installContext.fs.flush(),
    () => httpRegistry,
    twinHost,
    installContext.twinDurability,
  );
  return twins;
}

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
  force(): void;
  /** With the command's chunk, before anything runs. */
  installs?: NoCoiCommandInstalls;
  /** The project's. */
  readonly root: string;
  allowedCommands?: readonly string[];
} | null = null;

// One link view for the lifetime of an opted-in sandbox, including before first mount.
function projectFs() {
  return noCoiNpmImageUrl() === undefined ? projectContext.fs : syncMirror();
}

/** The page's own files calls go on beside a project command, until its Worker is given up. */
const besideCommand = (): boolean => busy === 'command' && !mustTerminate;

/** The npm image over the owner's store, fetched once per Worker; its analysis table (ADR-0684). */
let npmMounting: Promise<void> | undefined;
/** The project root the bash launchers are mounted for. */
let bashFor: string | undefined;
let npmAnalysis: Uint8Array | undefined;
function mountNpm(url: string, signal: AbortSignal): Promise<void> {
  const project = activeCommand?.root;
  npmMounting ??= (async () => {
    const beside = noCoiNpmFallback();
    const commands = beside === undefined;
    const { fetchNpmImage, npmMount, assertFreshSandbox } = await import('./npm-image.ts');
    if (commands) assertFreshSandbox(installContext.fs);
    const image = await fetchNpmImage(url, signal, '', beside);
    projectContext.mount(npmMount(installContext.fs, image.fs, '', commands, project));
    npmAnalysis = image.analysis;
  })().catch((error) => {
    npmMounting = undefined;
    throw error;
  });
  return npmMounting;
}

function installationSlug(registryUrl: string): string {
  return JSON.stringify(['rifty.no-coi-install/v1', registryUrl]);
}

const answering = (to: typeof send) => (result: ToolchainResult) =>
  to({ type: 'toolchain-result', result });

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
  npm?: NoCoiCommandInstall,
) {
  const loaders = composition.install;
  if (loaders === undefined) throw refusal('install');
  // One wait for all, before the first write: a chunk that fails to load leaves nothing behind.
  // The saved-toolchain module too: runBin after an install must not wait for it.
  const [{ installToolchainPackages, notKeptReport }, { installerVfs, stamps }] = await Promise.all(
    [
      loaders.installer(),
      installContext.installClaims(loaders.claims),
      import('./no-coi-saved-toolchain.ts'),
    ],
  );
  const identity = {
    root: input.cwd,
    slug: installationSlug(input.registryUrl),
    // `npm install <package>` makes the file; its text comes with the result.
    packageJsonText:
      npm && !syncMirror().existsSync(`${input.cwd}/package.json`)
        ? ''
        : new TextDecoder().decode(syncMirror().readFileBytesSync(`${input.cwd}/package.json`)),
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
    // Demoted already by the install whose script started this one.
    if (npm?.turns.runsScripts(root)) continue;
    const prior = await readInstallStamp(new SyncMirrorVfs(), root);
    if (prior === null) continue;
    const ancestorClaim = await stamps.demote({ root, slug: prior.slug }, { flush });
    await stamps.prepareTreeMutation(ancestorClaim);
  }
  const claim = await stamps.demote(identity, { flush });
  await stamps.prepareTreeMutation(claim);
  const packageScripts: PackageScriptStarter | undefined = npm && {
    run: npm.runPackageScript,
    rename: async (from, to) => syncMirror().renameSync(from, to),
    remove: (path) => installerVfs.rm(path, { recursive: true, force: true }),
    toGuestPath: (path) => path,
    during: (_plan, work) => npm.turns.during(input.cwd, work),
  };
  const result = await installToolchainPackages(
    input,
    installerVfs,
    npm && {
      ...npm,
      ...(packageScripts && { packageScripts }),
      keptTree: claim.keptTree === true,
    },
    // This op does not wait for the program, which tells the realm.
    httpRegistry && (JSON.parse(httpRegistry) as { origin: string }).origin,
  ).catch(async (error) => {
    await stamps.keepTree(claim, { flush });
    throw error;
  });
  if (result.packageJsonText !== undefined) identity.packageJsonText = result.packageJsonText;
  await flushMirror();
  const promotion = await stamps.promote(identity, {
    epoch: claim.epoch,
    packages: result.packages,
    flush,
  });
  if (npm && promotion.status === 'refused' && promotion.reason === 'identity-drift') {
    // A script changed package.json: installed, but not known to be of what it says now.
    const { installNotKeptReason } = await notKeptReport();
    const reason = installNotKeptReason(promotion, input.cwd);
    npm.context.stderr.write(`npm: WARNING: ${reason}\n`);
  } else if (promotion.status !== 'trusted') {
    throw new Error(`installation persistence proof refused: ${JSON.stringify(promotion)}`);
  }
  await flushMirror();
  return activationSnapshot(input.cwd, result.bindings);
}

async function openInstallation(input: Extract<ToolchainRequest, { op: 'open' }>['input']) {
  const { prepareSavedToolchain } = await import('./no-coi-saved-toolchain.ts');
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
    onProgress: (progress) => send({ type: 'progress', operation: 'snapshot', id, ...progress }),
  });
  return activationSnapshot(input.cwd, bindings);
}

async function runInstalledBin(
  input: Extract<ToolchainRequest, { op: 'run-bin' }>['input'],
): Promise<ToolchainResultValue> {
  const saved = early(import('./no-coi-saved-toolchain.ts'));
  const ready = await ownerProgram();
  const { prepareSavedToolchain } = await saved;
  await prepareSavedToolchain(input.cwd);
  const twinSubstitution = await (await ownerTwins()).launch(input.cwd, input.binPath);
  const exitCode = await ready.runBin(
    input,
    ready.net,
    twinSubstitution,
    () => twins?.cancel(),
    (restored) => {
      // Only a lost ADR-0601 identity discards a failed run's live mirror.
      mustTerminate = restored.identityLost;
      retirement.afterFlush ||= restored.retire;
    },
  );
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
// Refused before its claim: nothing started, so the Worker stays (as after a failed program load).
// One writer in flight: `onToolchainMessage`'s `busy` refuses a second op until this one settles.
let startBinRefusal: unknown;

async function startInstalledBin(
  input: Extract<ToolchainRequest, { op: 'start-bin' }>['input'],
): Promise<{ readonly port: number }> {
  if (residentPort !== null) {
    const error = new Error(`resident bin already owns port ${residentPort}`);
    error.name = 'SandboxResidentToolBusyError';
    throw error;
  }
  const saved = early(import('./no-coi-saved-toolchain.ts'));
  // Claimed once it can run: while it waits, an eval or fs that came first is not refused.
  const ready = await ownerProgram();
  const net = ready.net;
  if (net === undefined) {
    startBinRefusal = refusal('start-bin');
    throw startBinRefusal;
  }
  if (!claimSandboxToolchainResidentTransition()) {
    const error = new Error('resident launch transition is already active');
    error.name = 'SandboxToolchainBusyError';
    throw error;
  }
  try {
    const { prepareSavedToolchain } = await saved;
    await prepareSavedToolchain(input.cwd);
    const started = await net.startBin(
      input,
      await (await ownerTwins()).launch(input.cwd, input.binPath),
      {
        onOutput: (chunk, stream) => send({ type: stream, chunk }),
        // Its failure closes the Worker: what the bin wrote is saved first, as after a `runBin`.
        saveWrites: (limit) =>
          Promise.race([flushMirror(), limit]).catch((failure: Error) =>
            send({ type: 'stderr', chunk: `[rifty] ${failure.message}\n` }),
          ),
      },
    );
    residentPort = started.port;
    // Its Worker ends with it, as a process does: the port and every open answer go with the realm.
    // In memory storage its files go to the page with the end, as a retiring runBin's.
    const image = () => activationSnapshot(activationCwd ?? input.cwd, activationBindings);
    started.exited.then(
      (exitCode) => closeToolchainWorker({ exitCode }, runtimeBackend === 'memory' ? image : null),
      (error: unknown) =>
        hostQueueMicrotask(() => {
          throw error;
        }),
    );
    return { port: started.port };
  } finally {
    releaseSandboxToolchainResidentTransition();
  }
}

async function restoreActivation(state: ToolchainRecoveryState): Promise<void> {
  activationCwd = state.cwd;
  activationBindings = state.bindings;
  if (runtimeBackend === null) throw new Error('toolchain VFS backend is not ready');
  const { prepareSavedToolchain } = await import('./no-coi-saved-toolchain.ts');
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
    // The boot's own are there, or what is saved in their place stays.
    for (const path of state.directories ?? [])
      if (!PROGRAM_DIRS.includes(path)) fs.mkdirSync(path, { recursive: true });
    for (const file of state.files) {
      if (file.path.endsWith(suffix)) continue;
      fs.mkdirSync(dirname(file.path), { recursive: true });
      // The boot's empty directory, where the image has a file; one that holds anything refuses.
      fs.rmSync(file.path, { force: true });
      fs.writeFileSync(file.path, file.data);
    }
    // Not a claim's own: it is written last.
    const ordinary = <T>(by: Readonly<Record<string, T>> = {}) =>
      Object.entries(by).filter(([path]) => !path.endsWith(suffix));
    const modes = Object.fromEntries(ordinary(state.modes));
    applyRecoveryLinksAndModes(fs, { links: state.links, modes });
    const times = ordinary(state.times);
    applyRecoveryTimes(fs, times);
    await flushMirror();
    await installContext.fs.fence();
    for (const file of claims) {
      installContext.claims.write(file.path.slice(0, -suffix.length) || '/', file.data, {
        mkdirTree: true,
      });
      const mode = state.modes?.[file.path];
      if (mode !== undefined) fs.chmodSync(file.path, mode);
    }
    // Its claim, written into it, gave `node_modules` a new time.
    const claimed = new Set(claims.map((file) => dirname(file.path)));
    applyRecoveryTimes(
      fs,
      times.filter(([path]) => claimed.has(path)),
    );
    await flushMirror();
  }
  // TODO(backlog: distribution/no-coi-activation-bindings-shrink): state.bindings is unused here.
  await prepareSavedToolchain(state.cwd);
}

/**
 * Long ops that need no program: they start once it is installed (or failed), never across the
 * switch. Project fs does not wait, as root fs does not.
 */
const AFTER_INSTALL: ReadonlySet<ToolchainRequest['op']> = new Set([
  'install',
  'open',
  'apply-snapshot',
  'restore',
]);
async function dispatch(request: ToolchainRequest): Promise<ToolchainResultValue | undefined> {
  // An absent part refuses before anything waits or is claimed (ADR-0622); `command` in its body.
  if (request.op === 'install' && composition.install === undefined) throw refusal('install');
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
  if (AFTER_INSTALL.has(request.op)) {
    opened();
    await installed.then(
      () => {},
      () => {},
    );
  }
  if (request.op === 'project-fs') {
    const project = validateProjectOptions(request.input.project);
    await runtimeWorker.evalTurn();
    const fsResult = await handleWorkerFsRequest(request.input.request, {
      fs: linkView(projectContext.host(project.readonlyPaths)),
      // A running command's `require` keeps what it loaded, as in Node; its end drops the cache.
      invalidate: () => besideCommand() || invalidateRuntimeWorkerModules(),
      flush: flushProject,
      changes: true,
    });
    return { fsResult };
  }
  if (request.op === 'command') {
    const loadCommand = composition.projectCommand;
    if (loadCommand === undefined) throw refusal('command');
    const input = validateCommandInput(request.input);
    const controller = new AbortController();
    let force = (): void => {};
    const forced = new Promise<'forced'>((resolve) => {
      force = () => resolve('forced');
    });
    const imageUrl = noCoiNpmImageUrl();
    const fallback = noCoiNpmFallback();
    activeCommand = {
      id: request.id,
      controller,
      force,
      root: input.project.root,
      allowedCommands: imageUrl === undefined ? undefined : input.project.allowedCommands,
    };
    send({ type: 'toolchain-command-started', id: request.id });
    let command: ToolchainCommandResult;
    let installs: NoCoiCommandInstalls | undefined;
    let unsettled = false;
    let release: (() => void) | undefined;
    try {
      const commandChunk = early(loadCommand());
      // Claimed once it can run: while it waits, an eval or fs that came first is not refused.
      const { net, runScriptChild } = await ownerProgram();
      release = projectContext.activate(input.project);
      if (!claimSandboxToolchainResidentTransition()) {
        release();
        release = undefined;
        throw new Error('toolchain realm is already owned');
      }
      if (imageUrl !== undefined && fallback === undefined)
        await mountNpm(imageUrl, controller.signal);
      const { runNoCoiProjectCommand, createNoCoiCommandInstalls, bashMount } = await commandChunk;
      const { root } = activeCommand;
      if (bashFor !== root && !npmAnalysis) {
        projectContext.mount(bashMount(installContext.fs, '', root));
        bashFor = root;
      }
      installs = createNoCoiCommandInstalls(
        () => {
          if (composition.install === undefined) throw refusal('install');
        },
        input.registryUrl,
        installManifest,
        runScriptChild,
      );
      activeCommand.installs = installs;
      controller.signal.addEventListener('abort', installs.programs.stop, { once: true });
      const flush = async (terminalGap = false) => {
        // Already dead: force must not replace the gap with a second flush's cancellation.
        if (terminalGap && activeCommand) activeCommand.force = () => {};
        // What a stopped one puts back is part of what is kept.
        await installs?.programs.close();
        return checkedRuntimeFsFlush(flushProject);
      };
      const running = runNoCoiProjectCommand(input, controller.signal, {
        fs: projectFs(),
        externalNpm: imageUrl !== undefined && fallback === undefined,
        npmAnalysis: () => npmAnalysis,
        ...(imageUrl === undefined || fallback === undefined
          ? {}
          : {
              npmImage: { mount: () => mountNpm(imageUrl, controller.signal) },
            }),
        retirement,
        async prepareTwins(cwd, entry) {
          const owner = await ownerTwins();
          if (!controller.signal.aborted) return owner.launch(cwd, entry);
        },
        cancelTwins: async () => twins?.cancel(),
        onOutput(chunk, stream) {
          send({ type: 'toolchain-command-output', id: request.id, chunk, stream });
        },
        flush,
        effects: projectContext.effects,
        openProgramNet: net?.openProgramNet,
        install: installs.install,
      });
      const settled = await Promise.race([running, forced]);
      // Its program outlived Stop: the files go to the next realm, the program ends with this one.
      command =
        settled !== 'forced'
          ? settled
          : {
              status: 'cancelled',
              exitCode: null,
              effects: {
                applied: projectContext.effects(),
                persistence: await flush().catch(() => 'failed' as const),
              },
              requiresTermination: true,
              retire: true,
            };
      if (command.requiresTermination) {
        unsettled = true;
        mustTerminate = true;
        // A retired realm finished its command: its flushed state stands for the next realm.
        if (command.retire !== true) return { command };
      }
      const state =
        command.effects.persistence === 'failed'
          ? undefined
          : activationSnapshot(activationCwd ?? input.project.root, activationBindings);
      return { command, ...(state === undefined ? {} : { activationState: state }) };
    } finally {
      await installs?.programs.close();
      if (!unsettled) {
        invalidateRuntimeWorkerModules();
        activeCommand = null;
        if (release !== undefined) {
          release();
          releaseSandboxToolchainResidentTransition();
        }
      }
    }
  }
  if (request.op === 'apply-snapshot')
    return { activationState: await applySnapshot(request.input, request.id) };
  if (request.op === 'open') return { activationState: await openInstallation(request.input) };
  if (request.op === 'install') {
    if (noCoiNpmImageUrl() !== undefined && noCoiNpmFallback() === undefined)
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

let busy: ToolchainRequest['op'] | null = null;
let mustTerminate = false;
let closeToolchainWorker: ReturnType<typeof installToolchainCloseSignal>;
function onToolchainMessage(event: MessageEvent<{ type?: unknown; request?: unknown }>): void {
  if (event.data?.type === 'toolchain-program') {
    opened();
    armDeadline((event.data as { withinMs: number }).withinMs);
    return;
  }
  if (event.data?.type === 'toolchain-command-stop') {
    const { id, force } = event.data as { id?: unknown; force?: unknown };
    if (activeCommand !== null && activeCommand.id === id) {
      send({ type: 'toolchain-command-stopping', id });
      if (force === true) activeCommand.force();
      else activeCommand.controller.abort();
    }
    return;
  }
  if (event.data?.type !== 'toolchain') return;
  const request = event.data.request as ToolchainRequest;
  // Past the page's stop its own file calls alone are answered, as `fs-result`: no end the death made.
  const post = answering(request.op === 'project-fs' ? toPage : send);
  const beside = request.op === 'project-fs' && besideCommand();
  if (busy !== null && !beside) {
    const error = new Error('another sandbox toolchain operation is already active');
    error.name = 'SandboxToolchainBusyError';
    post({ id: request.id, ok: false, error: serializeRuntimeError(error) });
    return;
  }
  if (!beside) busy = request.op;
  void dispatch(request)
    .then(
      (value) => post({ id: request.id, ok: true, ...(value === undefined ? {} : { value }) }),
      (error: unknown) => {
        if (
          request.op === 'start-bin' &&
          residentPort === null &&
          error !== programFailure &&
          error !== startBinRefusal
        ) {
          closeToolchainWorker({ error: serializeRuntimeError(error) });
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
      if (!beside && !mustTerminate) busy = null;
    });
}

/**
 * An owner module's `start`: the composition is the only list of capabilities, groups and parts this
 * core runs with (ADR-0622); the dispatch hands `child`, the Worker entry's child stage. Until then
 * nothing runs. The owner module calls it, and the body is in here, not in a function beside: the other
 * forms built moved a chunk's imports in a host's Vite build (ADR-0622 2026-12-29).
 */
export function noCoiOwner(
  entryComposition: NoCoiOwnerComposition,
): (child: () => Promise<NoCoiChildModule>) => void {
  return (child) => {
    // One that disagrees with itself never opens: `createSandbox` rejects with its error.
    const refused = compositionError(entryComposition);
    if (refused) {
      installToolchainCloseSignal(send)({ error: serializeRuntimeError(refused) });
      return;
    }
    composition = entryComposition;
    fetchProgram(child);
    runtimeWorker = bootRuntimeWorker(
      { load: async () => (await ownerProgram()).runtime },
      composition.opfs,
      () => (besideCommand() ? linkView(projectContext.host()) : undefined),
      (within) => stopOwner(installContext.applicationFs, within),
    );
    installNoCoiChildFsOwner(
      self,
      (config) => {
        httpRegistry = config;
        void program.then(
          // Without net nothing in this realm routes to it.
          (ready) => ready.net?.installHttpRegistry(config),
          // The program that needs it reports the failure.
          () => {},
        );
      },
      () => activeCommand?.allowedCommands,
    );
    twinHost = captureTwinHost(runtimeWorker.host);
    getKernelHandlers().register('twin.prepare', async (request, caller) =>
      (twins ?? (await ownerTwins())).child(request, caller),
    );
    getKernelHandlers().register(NPM_MOUNT, async (): Promise<null | 'pending'> => {
      const url = noCoiNpmImageUrl();
      if (url === undefined || activeCommand === null) throw new Error('no npm image to mount');
      // The Service Worker ends a call at 30 s (sync-fs-bridge.ts); the child asks again.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pending = new Promise<'pending'>((resolve) => {
        timer = hostSetTimeout(() => resolve('pending'), 20_000);
      });
      const mounted = mountNpm(url, activeCommand.controller.signal).then(() => null);
      return Promise.race([mounted, pending]).finally(() => hostClearTimeout(timer));
    });
    getKernelHandlers().register(NPM_INSTALL, (call) => {
      if (!activeCommand?.installs) throw new Error('npm: no command is running');
      const detached = noCoiCallerEnded((call as { caller: string }).caller);
      return activeCommand.installs.programs.handle(call, { detached });
    });
    closeToolchainWorker = installToolchainCloseSignal(send);
    setRuntimeWorkerFsComposition(() => {
      installContext = createNoCoiInstallContext();
      projectContext = createNoCoiProjectFs(installContext.fs);
      setSyncMirror(projectContext.fs, { async: new SyncMirrorVfs() });
    });
    self.addEventListener('message', onToolchainMessage);
    void runtimeWorker.storage.then(({ backend: vfsBackend, reason }) => {
      runtimeBackend = vfsBackend;
      send({
        type: 'toolchain-ready',
        protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
        vfsBackend,
        ...(reason === undefined ? {} : { vfsReason: reason }),
        capabilities: composition.capabilities,
      });
    });
  };
}
