import { NotImplementedError, type SignalName } from '@riftydev/io';
import { guestDied, isGuestDead } from '@riftydev/kernel/internal';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  RIFTY_ACCOUNT,
  type RunNodeEntryOptions,
  type SerializedRuntimeError,
  type ToolchainCommandInput,
  type ToolchainCommandResult,
  activeRefs,
  analysisTableLookup,
  assertProjectCommand,
  awaitDrain,
  captureNodeProcessGlobals,
  classifyNodeInvocation,
  exitNodeProcessAfterJobs,
  installConsole,
  isNodeProcessExiting,
  nodeEvalEntryOptions,
  nodeInfoText,
  onNodeProcessEnd,
  openCommandHttp,
  openCommandStdio,
  runNodeEntry,
  setDefaultProcessOutputSink,
  takeUnhandledRejection,
} from '@riftydev/runtime-js/internal';
import {
  type CommandContext,
  Shell,
  type ShellCommand,
  ShellCommandLifecycleError,
  type ShellCommandResult,
  shellCommandExitCode,
} from '@riftydev/shell';
import type { FsSync } from '@riftydev/vfs';
import { npxContext } from '../glue/npm-commands.ts';
import type { NpmContext } from '../glue/npm-config.ts';
import { NPM_CLI, NPM_ROOT, NPX_CLI } from '../glue/npm-entry.ts';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';
import { routeNpm } from '../glue/npm-route.ts';
import { type NpmInstallCommand, createNpmScriptShellCommand } from '../glue/npm-scripts.ts';
import {
  runCapturedShellCommand,
  runNestedShellCommand,
} from '../glue/run-nested-shell-command.ts';
import { shellProcesses } from '../glue/shell-processes.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { declaredGapCause } from './declared-gap-cause.ts';
import { type NoCoiInvocationScope, openNoCoiInvocationScope } from './no-coi-invocation-scope.ts';
import type { NoCoiNet } from './no-coi-net.ts';
import { resolveNodeEntry } from './node-entry-resolve.ts';
import { npmRefusal } from './npm-process.ts';

export { bashMount } from './readonly-mount.ts';
export { createNoCoiCommandInstalls } from './no-coi-command-installs.ts';

interface CommandHooks {
  readonly externalNpm?: boolean;
  /** The npm image where rifty's own npm stays: mounted for a command it does not have. */
  readonly npmImage?: { readonly mount: () => Promise<void> };
  /** The mounted npm image's analysis table (ADR-0684): every program of the command looks it up. */
  readonly npmAnalysis?: () => Uint8Array | undefined;
  cancelTwins?(): Promise<void>;
  prepareTwins?(cwd: string, entry?: string): Promise<RunNodeEntryOptions['twinSubstitution']>;
  readonly retirement?: { afterFlush: boolean };
  readonly fs: FsSync;
  onOutput(chunk: string, stream: 'stdout' | 'stderr'): void;
  flush(terminalGap: boolean): Promise<'memory' | 'flushed'>;
  effects(): 'no' | 'yes' | 'unknown';
  install?(
    args: readonly string[],
    context: NpmContext,
    command: NpmInstallCommand,
    runPackageScript: PackageScriptStarter['run'],
  ): Promise<number>;
  /** The servers and connections of one `node`; absent without net, where none can listen. */
  readonly openProgramNet?: NoCoiNet['openProgramNet'];
}

/** rifty's own, before a program can replace it: Node's default action where nothing listens. */
const { kill } = riftyProcess;

const HostPromise = Promise;

function processExitCode(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as { code?: unknown; exitCode?: unknown };
  return candidate.code === 'RIFTY_PROCESS_EXIT' && typeof candidate.exitCode === 'number'
    ? candidate.exitCode
    : null;
}

/**
 * ADR-0445: the drain settled with the process's terminal, Node's status. Its
 * timers and children die with it; a pending import/fetch, or an entry not evaluated yet, outlives
 * it in this reused realm: `live`, the realm is retired after the command.
 */
function terminalExit(
  settlement: unknown,
  invocation: NoCoiInvocationScope,
  evaluating: boolean,
): { readonly exitCode: number; readonly live: boolean } | null {
  const exitCode = processExitCode(settlement);
  if (exitCode === null) return null;
  invocation.killChildren();
  invocation.clearWork();
  takeUnhandledRejection();
  return { exitCode, live: evaluating || activeRefs() > 0 };
}

function serializeError(error: unknown): SerializedRuntimeError {
  const cause = declaredGapCause(error) ?? error;
  if (!(cause instanceof Error)) return { name: 'Error', message: String(cause) };
  const detail = cause as Error & { code?: unknown; feature?: unknown; path?: unknown };
  return {
    name: cause.name,
    message: cause.message,
    ...(cause.stack === undefined ? {} : { stack: cause.stack }),
    ...(typeof detail.code === 'string' ? { code: detail.code } : {}),
    ...(typeof detail.feature === 'string' ? { feature: detail.feature } : {}),
    ...(typeof detail.path === 'string' ? { path: detail.path } : {}),
  };
}

/** npm's own failure after a gap; the gap itself is told by the command's end. */
function reportAfterGap(error: unknown, { stderr }: CommandContext): void {
  let message = 'the install failed after the gap';
  try {
    if (error instanceof ShellCommandLifecycleError) return;
    message = `${(error as Error).message}`;
  } catch {
    // What it threw cannot be read.
  }
  stderr.write(`npm: ${message}\n`);
}

/** One invocation owns the existing Shell, Node handler, event loop and checked persistence. */
export async function runNoCoiProjectCommand(
  input: ToolchainCommandInput,
  signal: AbortSignal,
  hooks: CommandHooks,
): Promise<ToolchainCommandResult> {
  let requiresTermination = false;
  let retireRealm = false;
  const retirement = hooks.retirement ?? { afterFlush: false };
  let lostSlot: string | null = null;
  let liveAfterExit = false;
  let terminalGap: NotImplementedError | null = null;
  /** Programs the gap ended, or refused after it. */
  let gapEnds = 0;
  let failed = false;
  let failure: unknown;
  let registryFailure: unknown;
  const install = hooks.install;
  const { npmAnalysis } = hooks;
  const analyses = npmAnalysis && {
    precomputedAnalysis: analysisTableLookup(NPM_ROOT, npmAnalysis),
  };
  /** A gap ended the program: cut the line, but keep its files before replacing the realm. */
  const cutLineAtGap = (end: unknown): void => {
    terminalGap = declaredGapCause(end);
    if (terminalGap === null) return;
    liveAfterExit = true;
    gapEnds += 1;
    throw new ShellCommandLifecycleError('A declared gap ended the program', { cause: end });
  };
  /** A program of a package's script ended at a gap: npm sees the script fail and goes on, the line
   * ends after npm. Not the host's failure (settlement, globals) nor a refusal of the shell's own: the
   * install fails with those. */
  const scriptMetGap = (end: unknown): boolean =>
    terminalGap !== null && !requiresTermination && end instanceof ShellCommandLifecycleError;
  const runInPlace = async (
    entry: RunNodeEntryOptions,
    argv: readonly string[],
    execArgv: readonly string[],
    ctx: CommandContext,
  ): Promise<number> => {
    // Stop is a signal to the program, which may read on to the end of its input.
    const { stdin } = ctx;
    const { signal: on } = new AbortController();
    openCommandStdio(
      stdin && { read: (n) => stdin.read(on, n), isFile: () => stdin.ready?.() === 'file' },
    );
    const invocation = openNoCoiInvocationScope();
    const net = hooks.openProgramNet?.();
    const endHttp = hooks.externalNpm || hooks.npmImage ? openCommandHttp() : undefined;
    const previous = {
      cwd: riftyProcess.cwd(),
      exitCode: riftyProcess.exitCode,
    };
    // The program may have kept its `console.log`.
    const print = (to: 'stdout' | 'stderr') => (chunk: string) => {
      if (!isGuestDead()) ctx[to].write(chunk);
    };
    const restoreConsole = installConsole({ stdout: print('stdout'), stderr: print('stderr') });
    // fd 1/2 themselves (`fs.writeSync`, an inheriting child): the exact bytes, as Node's.
    const previousSink = setDefaultProcessOutputSink((fd, bytes) =>
      (fd === 1 ? ctx.stdout : ctx.stderr).write(bytes),
    );
    let executionError: unknown;
    let executionFailed = false;
    let evaluating = true;
    // Ended while suspended there.
    let cutShort = false;
    const take = (sent: SignalName): void => {
      // Node: an exiting process runs no signal listener (its 'exit' jobs may still run).
      if (isNodeProcessExiting(riftyProcess)) return;
      try {
        kill(riftyProcess.pid, sent);
      } catch {
        // No listener: the process ended there, as Node's, without `'exit'`. What is left of an
        // entry suspended there may run before `onNodeProcessEnd` looks.
        cutShort = evaluating;
      }
    };
    const abort = (): void => take('SIGINT');
    ctx.signal?.addEventListener('abort', abort, { once: true });
    const leaveForeground = ctx.foreground?.join((sent) => {
      invocation.signalChildren(sent);
      take(sent);
    });
    try {
      riftyProcess.env = { ...ctx.env };
      riftyProcess.argv = [riftyProcess.execPath, ...argv];
      riftyProcess.execArgv = [...execArgv];
      // ADR-0445: each invocation starts with an unset exitCode, not exiting.
      resetNodeProcessExit(riftyProcess);
      setProcessCwd(ctx.cwd);
      try {
        // ADR-0594 §7: this shared realm keeps main's sequential drain (the entry's evaluation
        // first): ended at its drain, the evaluation could resume in a later run.
        // No `Promise.race` or `.finally`: the program may have replaced them.
        await new HostPromise<void>((resolve, reject) => {
          // Ends the wait for an entry that never settles; the drain then settles with the terminal.
          onNodeProcessEnd(riftyProcess, () => {
            cutShort ||= evaluating;
            resolve();
          });
          const evaluate = async (): Promise<void> => {
            try {
              await runNodeEntry(entry);
              resolve();
            } catch (error) {
              reject(error);
            } finally {
              evaluating = false;
            }
          };
          void evaluate();
        });
      } catch (error) {
        executionFailed = true;
        executionError = error;
        if (processExitCode(executionError) !== null) invocation.clearWork();
      }
      // The drain settles with the terminal, else runs the entry's scheduled work.
      let terminal: ReturnType<typeof terminalExit> = null;
      try {
        await awaitDrain({ hasRef: net?.holdLoop });
      } catch (error) {
        endHttp?.();
        terminal = terminalExit(error, invocation, evaluating || cutShort);
        if (terminal === null) {
          requiresTermination = true;
          failure = error;
          throw new ShellCommandLifecycleError('Node event-loop settlement failed', {
            cause: error,
          });
        }
        cutLineAtGap(error);
      }
      if (terminal !== null) {
        if (terminal.live) liveAfterExit = true;
        return terminal.exitCode;
      }
      if (executionFailed) {
        const exitCode = processExitCode(executionError);
        if (exitCode !== null) return exitCode;
        throw (
          declaredGapCause(executionError) ??
          (executionError instanceof Error ? executionError : new Error(String(executionError)))
        );
      }
      // Natural exit (ADR-0445 rule 6): `'exit'` once, the jobs its listeners queued,
      // then status `exitCode ?? 0`; the guest's output closes only after them.
      let naturalExit: unknown;
      try {
        await exitNodeProcessAfterJobs(riftyProcess);
      } catch (error) {
        naturalExit = error;
      }
      const exitCode = processExitCode(naturalExit);
      if (exitCode === null) throw naturalExit;
      cutLineAtGap(naturalExit);
      return exitCode;
    } finally {
      endHttp?.();
      ctx.signal?.removeEventListener('abort', abort);
      leaveForeground?.(null);
      // A rejected drain leaves the realm owned until the host physically terminates it.
      if (!requiresTermination) {
        invocation.end();
        // A request it left open would still call its code.
        if (net?.end()) liveAfterExit = true;
        // Close guest output in the exit turn, before joining any child delivery.
        restoreConsole();
        setDefaultProcessOutputSink(previousSink);
        resetNodeProcessExit(riftyProcess, true);
        riftyProcess.exitCode = previous.exitCode;
        setProcessCwd(previous.cwd);
        // Its code may still be resumed: from here on it reaches nothing (ADR-0651's border).
        if (liveAfterExit) {
          guestDied();
          net?.die();
        }
        await hooks.cancelTwins?.();
      }
    }
  };

  // Node: a process sees no global `require`, and its `-e`/`-p` bindings die
  // with it; a guest value under one survives (ADR-0418 correction 2026-11-18).
  const executeNode = async (
    entry: RunNodeEntryOptions,
    argv: readonly string[],
    execArgv: readonly string[],
    ctx: CommandContext,
  ): Promise<ShellCommandResult> => {
    // An earlier process of this command left a slot's value the realm cannot put
    // back: this process would observe it (Node: fresh). Loud rather than wrong. Lost
    // attributes or extensibility only (a frozen `Error`) run on, as main did (declared).
    if (liveAfterExit) {
      const refusal = new NotImplementedError(
        'no-coi.nodeAfterLiveExit',
        terminalGap === null
          ? 'an earlier node process in this command exited with a request, an import or a top-level await still pending, which this realm cannot end; run this node as its own command, let the earlier one call exit() once its awaits have settled, those of a finally block too, or use cross-origin isolation, where each process has its own realm'
          : `an earlier node process in this command ended at the gap ${terminalGap.feature}, which leaves this realm unfit for another; run this node as its own command, or use cross-origin isolation, where each process has its own realm`,
      );
      if (terminalGap === null) throw refusal;
      // `node x.js || true` of a later script would hide that it never ran.
      ctx.stderr.write(`node: ${refusal.message}\n`);
      gapEnds += 1;
      throw new ShellCommandLifecycleError(refusal.message, { cause: refusal });
    }
    if (lostSlot !== null)
      throw new NotImplementedError(
        'no-coi.nodeAfterRetiredRealm',
        `an earlier node process in this command left ${lostSlot}, so its value cannot be put back; run this node as its own command`,
      );
    if (ctx.signal?.aborted) return 130;
    const twinSubstitution = await hooks.prepareTwins?.(
      ctx.cwd,
      'entryPath' in entry ? entry.entryPath : undefined,
    );
    if (ctx.signal?.aborted) return 130;
    const launch: RunNodeEntryOptions = {
      ...entry,
      ...(twinSubstitution && { twinSubstitution }),
      ...(analyses && entry.kind !== 'worker-eval' && analyses),
    };
    const restoreGlobals = captureNodeProcessGlobals(entry.kind === 'eval', riftyProcess);
    const settled = await runInPlace(launch, argv, execArgv, ctx).then(
      (exitCode) => ({ ok: true as const, exitCode }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const restored = requiresTermination ? null : restoreGlobals();
    // A process or Error slot that cannot go back: the program's status
    // stands; the realm is retired after this command (ADR-0581).
    if (restored?.retire === true) retireRealm = true;
    if (restored?.retire === 'after-flush') retirement.afterFlush = true;
    lostSlot ??= restored?.lostValue ?? null;
    const unrestored = restored?.unrestored ?? null;
    if (unrestored !== null && terminalGap === null) {
      // A non-configurable binding or non-extensible globalThis: only a new realm returns it.
      requiresTermination = true;
      failure = new Error(
        `cannot restore globalThis.${unrestored} after this node process; the Worker is replaced`,
        settled.ok ? undefined : { cause: settled.error },
      );
      throw new ShellCommandLifecycleError('Node process globals not restored', { cause: failure });
    }
    if (!settled.ok) throw settled.error;
    // Exact: a program that ended itself after Stop has its own status, as in Node.
    return { code: settled.exitCode, signal: null };
  };

  /** npm's own file from the image. */
  const runNpmFile = async (
    entryPath: string,
    args: readonly string[],
    ctx: CommandContext,
  ): Promise<ShellCommandResult> => {
    await hooks.npmImage!.mount();
    const entry = { vfs: hooks.fs, entryPath, cwd: ctx.cwd };
    return executeNode(entry, [entryPath, ...args], [], ctx);
  };

  const makeShell = (cwd: string, env: Record<string, string>, shName?: string): Shell => {
    const shell = new Shell({
      shName,
      cwd,
      env,
      uid: RIFTY_ACCOUNT.uid,
      fileSystem: hooks.fs,
      allowBackground: false,
      processes: shellProcesses,
      oneProcess: true,
      npxContext,
      externalNpx: hooks.externalNpm,
      ...(hooks.npmImage ? { npxPackages: (args, ctx) => runNpmFile(NPX_CLI, args, ctx) } : {}),
      assertCommand(name) {
        // Only executed commands replace provenance; skipped branches retain it.
        registryFailure = undefined;
        assertProjectCommand(name, input.project.allowedCommands);
      },
      execBin: async (entryPath, args, ctx) => {
        const exit = await executeNode(
          {
            vfs: hooks.fs,
            entryPath,
            cwd: ctx.cwd,
            bin: entryPath.includes('/node_modules/.bin/'),
          },
          [entryPath, ...args],
          [],
          ctx,
        );
        // Ctrl-C ends npx itself, whatever the program it runs made of it.
        return ctx.argv0 === 'npx' && ctx.signal?.aborted ? { code: null, signal: 'SIGINT' } : exit;
      },
    });
    const ownNpm = createNpmScriptShellCommand(
      {
        vfs: new SyncMirrorVfs(),
        runScript: (_name, command, ctx) =>
          // A script line is npm's `sh -c` line.
          runNestedShellCommand(makeShell(ctx.cwd, { ...ctx.env }, 'sh'), command, ctx),
      },
      install === undefined
        ? undefined
        : async (args, context, command) => {
            try {
              return await install(args, context, command, (line, at) =>
                runCapturedShellCommand(
                  makeShell(at.cwd, { ...at.env }, 'sh'),
                  line,
                  at,
                  // `null`: it has no archive of its own (in another's tarball, a linked directory). npm runs
                  // nothing of it again over the tree such a failure leaves: the gap undoes the install.
                  at.env.npm_package_resolved === 'null' ? undefined : scriptMetGap,
                ),
              );
            } catch (error) {
              if ((error as { name?: unknown } | null)?.name === 'SandboxRegistryMissingError')
                registryFailure = error;
              throw error;
            }
          },
    );
    const npm: ShellCommand = async (args, ctx) => {
      const route = routeNpm(args);
      if (route.by === 'refusal') throw npmRefusal(route.command, route.instead);
      if (route.by === 'original' && hooks.npmImage) return runNpmFile(NPM_CLI, args, ctx);
      const before = gapEnds;
      let exit: ShellCommandResult = 1;
      let thrown: { readonly error: unknown } | undefined;
      try {
        exit = await ownNpm(args, ctx);
      } catch (error) {
        thrown = { error };
      }
      if (gapEnds === before) {
        if (thrown) throw thrown.error;
        return exit;
      }
      // npm has gone to its end, the project's own scripts too; the line that ran it goes no further.
      // An npm whose programs all ran returns, after the gap as well.
      try {
        // The gap's program may have replaced what npm called: reading what that threw may throw.
        if (thrown && !ctx.signal?.aborted) reportAfterGap(thrown.error, ctx);
      } finally {
        // biome-ignore lint/correctness/noUnsafeFinally: nothing the report meets lets the line go on.
        throw new ShellCommandLifecycleError('A declared gap ended a package script', {
          cause: terminalGap,
        });
      }
    };
    if (!hooks.externalNpm) shell.registerCommand('npm', npm);
    shell.registerCommand('node', async (args, ctx) => {
      const invocation = classifyNodeInvocation(args);
      switch (invocation.kind) {
        case 'version':
        case 'v8Options':
          ctx.stdout.write(await nodeInfoText(invocation.kind));
          return 0;
        case 'usageError':
          ctx.stderr.write(invocation.message);
          return 9;
        case 'eval':
          return executeNode(
            { ...nodeEvalEntryOptions(invocation), vfs: hooks.fs, cwd: ctx.cwd },
            invocation.scriptArgs,
            invocation.execArgv,
            ctx,
          );
        case 'entry': {
          const entryPath = resolveNodeEntry(ctx.cwd, invocation.arg);
          // `npm_execpath`: the same npm as by name.
          if (entryPath === NPM_CLI && !hooks.externalNpm)
            return npm([...invocation.scriptArgs], ctx);
          return executeNode(
            { vfs: hooks.fs, entryPath, cwd: ctx.cwd },
            [entryPath, ...invocation.scriptArgs],
            invocation.execArgv ?? [],
            ctx,
          );
        }
      }
    });
    return shell;
  };

  const shell = makeShell(input.cwd, { ...input.env });
  let exitCode: number | null = null;
  let stopping: Promise<void> | undefined;
  const cancel = () => {
    stopping = hooks.cancelTwins?.();
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const result = await shell.run(input.command, {
      signal,
      onChunk: hooks.onOutput,
      awaitAbortSettlement: true,
      // Each project run has a shell of its own.
      last: true,
    });
    exitCode = shellCommandExitCode(result.exit);
    if (exitCode !== 0 && registryFailure !== undefined) {
      failed = true;
      failure = registryFailure;
    }
  } catch (error) {
    failed = true;
    failure ??= error;
  } finally {
    signal.removeEventListener('abort', cancel);
    await stopping;
    await shell.dispose();
  }
  if (requiresTermination) {
    return {
      status: signal.aborted ? 'cancelled' : 'failed',
      exitCode: null,
      effects: { applied: 'unknown', persistence: 'unknown' },
      error: serializeError(failure),
      requiresTermination: true,
    };
  }
  let persistence: ToolchainCommandResult['effects']['persistence'];
  try {
    persistence = await hooks.flush(terminalGap !== null);
  } catch (error) {
    persistence = 'failed';
    failed = true;
    failure = error;
  }
  if (terminalGap !== null) {
    failed = true;
    exitCode = null;
    failure = terminalGap;
  }
  return {
    status: failed ? 'failed' : signal.aborted ? 'cancelled' : 'exited',
    exitCode,
    effects: { applied: hooks.effects(), persistence },
    ...(failed ? { error: serializeError(failure) } : {}),
    ...(retireRealm || liveAfterExit || (retirement.afterFlush && persistence !== 'failed')
      ? { requiresTermination: true, retire: true as const }
      : {}),
  };
}
