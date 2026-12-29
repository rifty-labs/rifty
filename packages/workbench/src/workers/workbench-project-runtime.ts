import { NotImplementedError } from '@riftydev/io';
import { readRootProcessSnapshot } from '@riftydev/kernel';
import {
  NODE_REPL_GAP,
  RIFTY_ACCOUNT,
  classifyNodeInvocation,
  nodeInfoText,
} from '@riftydev/runtime-js/internal';
import { binNameOf, createPreviewScope } from '@riftydev/shadow-registry/runtime/common';
import {
  type BinExecutor,
  type CommandContext,
  type ProcessExit,
  Shell,
  type ShellCommandResult,
} from '@riftydev/shell';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import { npxContext } from '../glue/npm-commands.ts';
import { NPM_CLI, NPX_CLI } from '../glue/npm-entry.ts';
import type { NpmImageMode } from '../glue/npm-image-mode.ts';
import { isGlobalInstall, routeNpm } from '../glue/npm-route.ts';
import type { OwnerToPageFrame, PageToOwnerFrame } from '../glue/pty-protocol.ts';
import { reachableCwd } from '../glue/reachable-cwd.ts';
import {
  runCapturedShellCommand,
  runNestedShellCommand,
} from '../glue/run-nested-shell-command.ts';
import { onNpmSignal, shellProcesses } from '../glue/shell-processes.ts';
import { nodeProjectRootShellCommand } from '../workbench/internal/node-command.ts';
import type { NodeServerPackageConfig } from '../workbench/internal/project-package-config.ts';
import { toProjectPath } from '../workbench/project-file-boundary.ts';
import { isBinShimPath } from './bin-entry-path.ts';
import { createDevServerController } from './dev-server-controller.ts';
import { type GuestRoots, createGuestLayout, resolveGuestPath } from './guest-layout.ts';
import { resolveNodeEntry } from './node-entry-resolve.ts';
import { readNodeWorkerRuntimeConfig } from './node-worker-runtime-config.ts';
import type { NpmProgramInstall } from './npm-install-route.ts';
import { npmRefusal } from './npm-process.ts';
import { TERMINAL_LOGIN } from './opened-project-npm.ts';
import { createOwnerChildBinExecutor } from './owner-child-bin-executor.ts';
import { createOwnerChildDevServer } from './owner-child-dev-server.ts';
import {
  type OwnerNodeExecution,
  createOwnerChildNodeExecutor,
} from './owner-child-node-executor.ts';
import type {
  OwnerNpmCommandOptions,
  OwnerPackageConfig,
  OwnerPackageState,
} from './owner-package-state.ts';
import { createOwnerProcessListCommand } from './owner-process-list-command.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';
import {
  createInstalledBinPreviewHooks,
  createNodePreviewRunHooks,
  createPreviewOriginCapture,
  runPtyDevServerShellCommand,
} from './preview-producer-bindings.ts';
import { createPreviewRegistry } from './preview-registry.ts';
import {
  type ProjectTerminalNamespace,
  createProjectTerminalNamespace,
} from './project-terminal-namespace.ts';
import { createPtyServer } from './pty-server.ts';

export interface WorkbenchProjectRuntimeOptions {
  /** Materializer-owned root. Page claims and project ids are resolved before this seam. */
  readonly projectRoot: string;
  /** Guest mount point of the project (Workbench `publicProjectRoot`, ADR-0531). */
  readonly publicRoot: string;
  /** Exact config already activated by the lifetime package authority. */
  readonly packageConfig: OwnerPackageConfig;
  readonly authority: OwnerVfsAuthority;
  readonly terminalFs?: FsSync;
  readonly packageState: OwnerPackageState;
  readonly installOnRun?: boolean;
  readonly npm?: {
    readonly fs: FsSync;
    readonly prepare: (signal: AbortSignal) => Promise<void>;
    readonly registry?: string;
    readonly mode?: NpmImageMode;
  };
  readonly nodeEntryWorkerUrl: string;
  readonly devServerWorkerUrl: string;
  readonly previewPrefix?: string;
  readonly nodeWorkerRuntimeEnv: Readonly<Record<string, string>>;
  /** Project VFS owns package FIFO, semantic evidence, and reply publication. */
  readonly mutationGuard: VfsMutationGuard;
  /** Owner-applied VFS state must precede every observable PTY completion. */
  readonly publicationBarrier: () => Promise<void>;
  /** Optional consumer of real npm invocation facts. */
  readonly observeNpmOperation?: OwnerNpmCommandOptions['observeOperation'];
  /** Raw project-local PTY frames; lifetime owner wraps tokens outside this module. */
  readonly send: (frame: OwnerToPageFrame) => void;
}

export interface WorkbenchProjectRuntime {
  handlePtyFrame(frame: PageToOwnerFrame): void | Promise<void>;
  /** `npm install` or `uninstall` a program of the project started. */
  readonly installForProgram: NpmProgramInstall;
  /** Fence producers synchronously; settle children, packages, then durability. */
  close(): Promise<void>;
}

interface CloseFailure {
  readonly phase: 'preview-fence' | 'pty' | 'packages' | 'durability';
  readonly error: unknown;
}

const CLOSE_PHASE_ORDER: Readonly<Record<CloseFailure['phase'], number>> = Object.freeze({
  pty: 0,
  'preview-fence': 1,
  packages: 2,
  durability: 3,
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertProjectRoot(options: WorkbenchProjectRuntimeOptions): string {
  if (
    typeof options.projectRoot !== 'string' ||
    !isAbsolute(options.projectRoot) ||
    normalizePath(options.projectRoot) !== options.projectRoot
  ) {
    throw new TypeError('Workbench project root must be an absolute normalized owner path');
  }
  if (options.packageConfig.cfg.root !== options.projectRoot) {
    throw new TypeError('Workbench package config root does not match the owner project root');
  }
  if (options.authority.statSyncOrNull(options.projectRoot)?.isDirectory !== true) {
    throw new TypeError(`Workbench owner project root is not a directory: ${options.projectRoot}`);
  }
  return options.projectRoot;
}

function assertCleanFlush(report: Awaited<ReturnType<OwnerVfsAuthority['flush']>>): void {
  if (report === undefined || report.total === 0) return;
  const details = report.failures
    .map((failure) => `${failure.op} ${failure.path}: ${failure.message}`)
    .join('; ');
  throw new Error(
    `${String(report.total)} unhealed persistence failure(s)${details ? `: ${details}` : ''}`,
  );
}

function publicNodeServerConfig(
  cfg: NodeServerPackageConfig,
  namespace: ProjectTerminalNamespace,
): NodeServerPackageConfig {
  return {
    ...cfg,
    root: namespace.layout.publicRoot,
    entryPath: namespace.toGuestPath(cfg.entryPath),
    seedFiles: Object.fromEntries(
      Object.entries(cfg.seedFiles).map(([path, content]) => [
        namespace.toGuestPath(path),
        content,
      ]),
    ),
  };
}

function projectSeedCwd(
  namespace: ProjectTerminalNamespace,
  ownerCwd: string | undefined,
): string | undefined {
  if (ownerCwd === undefined) return undefined;
  try {
    return namespace.toGuestPath(ownerCwd);
  } catch {
    return undefined;
  }
}

/** One active Workbench project; the lifetime owner retains storage/package authorities. */
export function createWorkbenchProjectRuntime(
  options: WorkbenchProjectRuntimeOptions,
): WorkbenchProjectRuntime {
  const projectRoot = assertProjectRoot(options);
  const layout = createGuestLayout(options.publicRoot, projectRoot, !!options.npm);
  // `fallback`: rifty's npm stays, the image answers what it does not have.
  const originalNpm = options.npm?.mode === 'fallback' ? undefined : options.npm;
  // Every Shell here is a terminal session's (`project.run` included).
  const login: Readonly<Record<string, string>> = !originalNpm
    ? TERMINAL_LOGIN
    : {
        ...TERMINAL_LOGIN,
        ...(options.packageConfig.cfg.runtime === 'node-server'
          ? { PORT: String(options.packageConfig.cfg.port) }
          : {}),
        ...(originalNpm.registry
          ? { npm_config_registry: originalNpm.registry }
          : { npm_config_offline: 'true' }),
      };
  const guestRoots: GuestRoots = Object.freeze({
    remoteFsRoot: projectRoot,
    publicRoot: layout.publicRoot,
  });
  const namespace = createProjectTerminalNamespace({
    layout,
    fileSystem: options.terminalFs ?? options.npm?.fs ?? options.authority,
    mutationGuard: options.mutationGuard,
    assertPortablePaths: (paths) => options.authority.assertPortablePaths(paths),
  });
  // A guest path with no owner tree (a mount ancestor such as `/`) maps to the
  // project root: owner PTY state and package admission are project-scoped.
  const ownerPathOrRoot = (path: string): string => {
    const resolved = resolveGuestPath(layout, path);
    return resolved.kind === 'mount' ? resolved.owner : projectRoot;
  };
  /** Per PTY session (set at `pty:open`): login defaults its seed did not bring (ADR-0531 §6). */
  const seededLogin = new Map<string, readonly string[]>();
  // An unchanged injected default stays out of the reported state, so a
  // persisted terminal state round-trips exactly (ADR-0278).
  const reportedEnv = (sid: string, env: Readonly<Record<string, string>>) => {
    const reported = { ...env };
    for (const key of seededLogin.get(sid) ?? []) {
      if (reported[key] === login[key]) delete reported[key];
    }
    return reported;
  };
  const send = (frame: OwnerToPageFrame): void => {
    if (frame.type === 'pty:exit') {
      options.send({
        ...frame,
        cwd: ownerPathOrRoot(frame.cwd),
        env: reportedEnv(frame.sid, frame.env),
      });
      return;
    }
    if (frame.type === 'pty:dev-server' && frame.cwd !== undefined) {
      options.send({ ...frame, cwd: ownerPathOrRoot(frame.cwd) });
      return;
    }
    options.send(frame);
  };
  const previews = createPreviewRegistry({ send, previewPrefix: options.previewPrefix });
  let binSequence = 0;
  let nodeSequence = 0;
  let closePromise: Promise<void> | undefined;
  const reserveChildAdmission = (path: string) =>
    options.packageState.reserveChildAdmission(ownerPathOrRoot(path));
  const directNodeServerCommand =
    options.packageConfig.cfg.runtime === 'node-server'
      ? // The npm `dev` script names the entry relative to the project root.
        nodeProjectRootShellCommand(toProjectPath(projectRoot, options.packageConfig.cfg.entryPath))
      : null;

  const ownerNodeExecutor = createOwnerChildNodeExecutor(
    options.nodeEntryWorkerUrl,
    options.nodeWorkerRuntimeEnv,
    reserveChildAdmission,
  );
  const devServer =
    options.packageConfig.cfg.runtime === 'node-server'
      ? (() => {
          const cfg = options.packageConfig.cfg;
          const childCfg = publicNodeServerConfig(cfg, namespace);
          const child = createOwnerChildDevServer(
            options.devServerWorkerUrl,
            readNodeWorkerRuntimeConfig(options.nodeWorkerRuntimeEnv, 'workbench-project-runtime'),
            reserveChildAdmission,
          );
          return createDevServerController({
            lifecycle: previews,
            boot: (ctx, origin) =>
              child.boot({
                command: directNodeServerCommand ?? undefined,
                signal: ctx.signal,
                foreground: ctx.foreground,
                process: ctx.process,
                log: (chunk, stream) => ctx[stream].write(chunk),
                params: {
                  cfg: childCfg,
                  env: { ...ctx.env },
                  guestRoots,
                  previewScope: createPreviewScope(),
                  isTTY: ctx.isTTY === true,
                  stderrIsTTY: ctx.stderrIsTTY,
                  outputs: ctx.outputs,
                  cols: ctx.cols ?? 80,
                  rows: ctx.rows ?? 24,
                  terminal: ctx.terminal,
                },
                // Workbench has no page-owned VFS mirror: child writes already
                // land in the sole owner authority and its revision stream.
                onSnapshotDirty: () => {},
                onPortsChanged: (ports, previewScope) => {
                  // The project's own port, whatever else its program listens on.
                  const next = ports.includes(cfg.port) ? cfg.port : ports[0];
                  if (next === undefined) previews.clearDevServer();
                  else previews.setDevServer(next, previewScope, { origin, cwd: ctx.cwd });
                },
                flush: () => options.authority.flush(),
              }),
          });
        })()
      : null;

  /** `env` as is: the login baseline is the session's (`pty:open`), never a child's. */
  const makeShell = (
    cwd: string | undefined,
    env: Record<string, string>,
    /** Absent: nobody's terminal, as an install script of a package. */
    ptySid: string | undefined,
    shellOrigin: NonNullable<OwnerNpmCommandOptions['shellOrigin']>,
  ): Shell => {
    const captureOrigin = createPreviewOriginCapture(ptySid);
    const childBinExecutor = createOwnerChildBinExecutor(
      options.nodeEntryWorkerUrl,
      options.nodeWorkerRuntimeEnv,
      reserveChildAdmission,
      createInstalledBinPreviewHooks({
        captureOrigin,
        allocateSid: () => `workbench-bin-${++binSequence}`,
        previews,
      }),
      (request) => ({
        ...request,
        guestRoots,
        ...(options.packageConfig.cfg.runtime === 'node-server' &&
        isBinShimPath(request.shimPath) &&
        binNameOf(request.shimPath) === 'nodemon'
          ? {
              previewScope: createPreviewScope(),
              env: {
                ...request.env,
                PORT: String(options.packageConfig.cfg.port),
              },
            }
          : {}),
      }),
    );
    const executeInstalledBin: BinExecutor = async (binPath, args, ctx, spelled) => {
      await options.packageState.reassertTemplateNodeModules(options.packageConfig);
      return childBinExecutor(binPath, args, ctx, spelled);
    };
    const spawnNpm = (
      entryPath: string,
      line: string,
      args: readonly string[],
      ctx: CommandContext,
    ) =>
      spawnNodeEntry(
        { kind: 'program', entryPath, execArgv: [] },
        [...args],
        ctx,
        [line, ...args].join(' '),
      );
    const shell = new Shell({
      shName: shellOrigin === 'npm-script' ? 'sh' : undefined,
      cwd: reachableCwd(namespace.fileSystem, projectSeedCwd(namespace, cwd), layout.publicRoot),
      npxContext,
      externalNpx: !!originalNpm,
      ...(options.npm && !originalNpm
        ? { npxPackages: (args, ctx) => spawnNpm(NPX_CLI, 'npm exec', args, ctx) }
        : {}),
      env,
      uid: RIFTY_ACCOUNT.uid,
      execBin: executeInstalledBin,
      execSh: async (zero, args, ctx) => {
        await options.packageState.reassertTemplateNodeModules(options.packageConfig);
        return childBinExecutor.sh(zero, args, ctx);
      },
      fileSystem: namespace.fileSystem,
      mutationGuard: namespace.mutationGuard,
      assertPortablePaths: namespace.assertPortablePaths,
      processes: shellProcesses,
    });
    const npm = options.packageState.createNpmCommand(
      async (name, command, ctx) => {
        if (name === 'dev' && command === directNodeServerCommand && devServer !== null) {
          await options.packageState.reassertTemplateNodeModules(options.packageConfig);
          return runPtyDevServerShellCommand({
            captureOrigin,
            controller: devServer,
            ctx: {
              ...ctx,
              // The job is npm's: the server is its child.
              ...(ctx.process ? { process: { ...ctx.process, replace: false } } : {}),
              cwd: namespace.toGuestPath(ctx.cwd),
              fileSystem: namespace.fileSystem,
              mutationGuard: namespace.mutationGuard,
              assertPortablePaths: namespace.assertPortablePaths,
            },
          });
        }
        // A script line is npm's `sh -c` line.
        // A temporary install server belongs to npm, never to the runtime after &&.
        const installing =
          options.installOnRun &&
          (ctx.env.npm_command === 'install' || ctx.env.npm_command === 'ci');
        const nested = makeShell(
          ctx.cwd,
          { ...ctx.env },
          installing ? undefined : ptySid,
          'npm-script',
        );
        const exit = await runNestedShellCommand(nested, command, ctx);
        if (devServer !== null) previews.publish();
        return exit;
      },
      {
        ...npmHost,
        shellOrigin,
        ...(options.observeNpmOperation === undefined
          ? {}
          : { observeOperation: options.observeNpmOperation }),
      },
    );
    if (!originalNpm)
      shell.registerCommand('npm', async (args, ctx) => {
        const route = routeNpm(args);
        if (route.by === 'refusal') throw npmRefusal(route.command, route.instead);
        if (route.by === 'original' && options.npm) return spawnNpm(NPM_CLI, 'npm', args, ctx);
        try {
          return await npm(args, ctx);
        } catch (error) {
          if (options.npm && isGlobalInstall(error)) return spawnNpm(NPM_CLI, 'npm', args, ctx);
          return namespace.rethrowOwnerError(error);
        }
      });
    shell.registerCommand('ps', createOwnerProcessListCommand(readRootProcessSnapshot));
    const spawnNodeEntry = (
      execution: OwnerNodeExecution,
      scriptArgs: readonly string[],
      ctx: CommandContext,
      command: string,
    ): Promise<ProcessExit> => {
      const sid = `workbench-node-${++nodeSequence}`;
      const previewScope = createPreviewScope();
      return ownerNodeExecutor(
        execution,
        scriptArgs,
        ctx,
        createNodePreviewRunHooks({
          origin: captureOrigin(ctx),
          previews,
          cwd: ctx.cwd,
          sid,
          previewScope,
          guestRoots,
          command,
        }),
      );
    };
    shell.registerCommand('node', async (args, ctx): Promise<ShellCommandResult> => {
      const invocation = classifyNodeInvocation(args);
      const command = ['node', ...args].join(' ');
      switch (invocation.kind) {
        case 'version':
        case 'v8Options':
          ctx.stdout.write(await nodeInfoText(invocation.kind));
          return 0;
        case 'usageError':
          ctx.stderr.write(invocation.message);
          return 9;
        case 'eval': {
          if (invocation.fromStdin && ctx.terminalInput !== undefined) {
            // TODO(backlog: runtime-js/node-cli-bare-repl)
            throw new NotImplementedError('workbench.node.repl', NODE_REPL_GAP);
          }
          const { scriptArgs, ...execution } = invocation;
          // No input at all (`node &`): the empty program, as from sh's /dev/null.
          const noInput = invocation.fromStdin && ctx.stdin === undefined;
          return spawnNodeEntry(
            execution,
            scriptArgs,
            noInput
              ? { ...ctx, stdin: { read: async () => null, ready: () => 'file' as const } }
              : ctx,
            command,
          );
        }
        case 'entry': {
          const entryPath = resolveNodeEntry(ctx.cwd, invocation.arg);
          return spawnNodeEntry(
            { kind: 'program', entryPath, execArgv: invocation.execArgv ?? [] },
            invocation.scriptArgs,
            ctx,
            command,
          );
        }
      }
    });
    return shell;
  };

  const npmHost = {
    mapInvocationContext: namespace.toOwnerContext,
    toGuestPath: namespace.toGuestPath,
    packageScripts: {
      toGuestPath: namespace.toGuestPath,
      rename: async (from, to) => options.authority.renameSync(from, to),
      remove: async (path) => options.authority.rmSync(path, { recursive: true, force: true }),
      run: (line, at) =>
        runCapturedShellCommand(
          makeShell(at.cwd, { ...at.env }, undefined, 'npm-script'),
          line,
          at,
        ),
      onSignal: onNpmSignal,
    },
  } satisfies OwnerNpmCommandOptions;

  const ptyServer = createPtyServer({
    send,
    makeShell: (seed, sid) =>
      makeShell(seed?.cwd, { ...login, ...(seed?.env ?? {}) }, sid, 'terminal'),
    prepareShell: originalNpm?.prepare,
    // A command's end admits what it gathered (ADR-0643), not waiting: back at the prompt its writes
    // are in the commit in flight or queued right behind it, as before gathering.
    beforeExit: () => options.publicationBarrier().finally(() => void options.authority.flush()),
    onPreviewReq: () => previews.publish(),
    onDevServerReq: () => previews.publishDev(),
    onDevConfig: () =>
      Promise.reject(new Error('Workbench project config is immutable for the active project')),
  });

  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    let resolveClose!: () => void;
    let rejectClose!: (error: unknown) => void;
    closePromise = new Promise<void>((resolve, reject) => {
      resolveClose = resolve;
      rejectClose = reject;
    });
    const failures: CloseFailure[] = [];

    let ptyClosing: Promise<void>;
    try {
      ptyClosing = ptyServer.close();
    } catch (error) {
      failures.push({ phase: 'pty', error });
      ptyClosing = Promise.resolve();
    }

    try {
      previews.close();
    } catch (error) {
      failures.push({ phase: 'preview-fence', error });
    }

    const finalize = (async () => {
      try {
        await ptyClosing;
      } catch (error) {
        failures.push({ phase: 'pty', error });
      }
      try {
        await options.packageState.quiesce();
      } catch (error) {
        failures.push({ phase: 'packages', error });
      }
      try {
        assertCleanFlush(await options.authority.flush());
      } catch (error) {
        failures.push({ phase: 'durability', error });
      }
      if (failures.length === 0) return;
      const phaseErrors = failures
        .sort((left, right) => CLOSE_PHASE_ORDER[left.phase] - CLOSE_PHASE_ORDER[right.phase])
        .map(
          (failure) =>
            new Error(`${failure.phase}: ${errorMessage(failure.error)}`, { cause: failure.error }),
        );
      throw new AggregateError(
        phaseErrors,
        `Workbench project runtime close failed: ${phaseErrors
          .map((failure) => failure.message)
          .join('; ')}`,
      );
    })();
    void finalize.then(resolveClose, rejectClose);
    return closePromise;
  };

  // Scripts run in the program's own npm process (npm-process-run.ts): only installs come here.
  const noScripts = () => Promise.reject(new Error('an npm script reached the owner'));
  const programNpm = options.packageState.createNpmCommand(noScripts, {
    ...npmHost,
    packageScripts: {
      ...npmHost.packageScripts,
      // The program's process is all npm, though its scripts do not replace it.
      onSignal: ({ pid }, listener) => onNpmSignal({ pid, replace: true }, listener),
    },
    relayed: true,
    ...(options.observeNpmOperation === undefined
      ? {}
      : { observeOperation: options.observeNpmOperation }),
  });

  const installForProgram: NpmProgramInstall = async ({ args, cwd, env }, write, signal, npm) => {
    const stdout = { write: (text: string) => write(1, text) };
    const stderr = { write: (text: string) => write(2, text) };
    try {
      const exit = await programNpm([...args], {
        cwd,
        env: { ...env },
        stdout,
        stderr,
        signal,
        // The scripts are its children.
        ...(npm === undefined ? {} : { process: { pid: npm, replace: false } }),
      });
      return typeof exit === 'number' ? exit : (exit.code ?? 1);
    } catch (error) {
      return namespace.rethrowOwnerError(error);
    }
  };

  return Object.freeze({
    installForProgram,
    handlePtyFrame(frame: PageToOwnerFrame): void | Promise<void> {
      // Provenance lives with the session: set when an open creates it (a repeated
      // open keeps the Shell), dropped when its close settles.
      if (frame.type === 'pty:open' && !seededLogin.has(frame.sid)) {
        const seeded = frame.env ?? {};
        seededLogin.set(
          frame.sid,
          Object.keys(login).filter((key) => !Object.hasOwn(seeded, key)),
        );
      }
      const handled = ptyServer.handleFrame(frame);
      if (frame.type !== 'pty:close') return handled;
      return Promise.resolve(handled).finally(() => seededLogin.delete(frame.sid));
    },
    close,
  });
}
