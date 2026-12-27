import { browserGlobals } from '@riftydev/io';
import {
  type PortRegistrationOwner,
  isPortRegisteredBy,
  listPorts,
  onRegistryChange,
  portsHoldLoop,
} from '@riftydev/net';
import { createNetBuiltinOverrides } from '@riftydev/net/internal/builtins';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  type RunNodeEntryOptions,
  awaitsStdin,
  createModuleLoaderWithBuiltinOverrides,
  drainProgramEntry,
  exitNodeProcessAfterJobs,
  forgetSharedRealm,
  isNodeProcessExiting,
  noCoiChildPorts,
  runNodeEntry,
  terminateFatal,
} from '@riftydev/runtime-js/internal';
import type { FsSync } from '@riftydev/vfs';
import { NotImplementedError as VfsNotImplementedError } from '@riftydev/vfs/internal';
import { declaredGapCause } from './declared-gap-cause.ts';

// The host's: Node's globals replace the realm's timers when they install, and those stop with the
// process, whose end this module reports.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const hostClearTimeout = globalThis.clearTimeout.bind(globalThis);

/** To listen, unless the caller gives another. */
const LISTEN_LIMIT_MS = 30_000;
/** To save what an ended program wrote. */
const SAVE_LIMIT_MS = 10_000;

export interface ResidentNodeEntryInput {
  readonly vfs: FsSync;
  readonly cwd: string;
  readonly entryPath: string;
  readonly args: readonly string[];
  readonly twinSubstitution?: NonNullable<RunNodeEntryOptions['twinSubstitution']>;
  readonly requestedPort: number;
  /** Before the process's end is told. `limit` rejects. */
  readonly saveWrites: (limit: Promise<never>) => Promise<void>;
  readonly timeoutMs?: number | undefined;
}

export interface StartedResidentNodeEntry {
  readonly port: number;
  /** The process's exit code once it ended by itself, what it wrote saved. */
  readonly exited: Promise<number>;
}

function portInUseError(port: number): Error {
  const error = new Error(`resident port ${port} is already in use`);
  Object.assign(error, { code: 'EADDRINUSE' });
  return error;
}

function portOwnershipError(port: number): Error {
  const error = new Error(`resident port ${port} was not registered by the selected installed bin`);
  error.name = 'SandboxResidentPortOwnershipError';
  return error;
}

/** How a process that ended before it listened is reported; a declared gap stays the named throw. */
function residentEnd(end: unknown, port: number): unknown {
  const gap = declaredGapCause(end);
  if (gap !== null) return gap;
  const signal = end as { code?: unknown; exitCode?: unknown; cause?: unknown } | null;
  // `process.*` gaps are vfs's class (both layers define one).
  if (signal?.cause instanceof VfsNotImplementedError) return signal.cause;
  if (signal?.code !== 'RIFTY_PROCESS_EXIT' || typeof signal.exitCode !== 'number') return end;
  const error = new Error(
    `resident bin exited with code ${signal.exitCode} before it listened on port ${port}`,
    signal.cause === undefined ? undefined : { cause: signal.cause },
  );
  error.name = 'SandboxResidentExitError';
  return Object.assign(error, { exitCode: signal.exitCode });
}

/** Rejects once the launched process ended: its exit, a fatal error, or a loop with nothing left. */
async function rejectAtProcessEnd(
  completion: Promise<void>,
  portOpen: () => boolean,
  stderrWrite: typeof riftyProcess.stderr.write,
): Promise<never> {
  // Node prints and exits inside TriggerUncaughtException: to fd 2, not to a guest's `stderr.write`.
  // An exit already taken stands.
  const fatal = (error: unknown): unknown => {
    Reflect.set(riftyProcess.stderr, 'write', stderrWrite);
    return terminateFatal(error) ?? error;
  };
  // A callback's throw, once rifty's own listener found no process listener for it.
  const onUncaught = (event: ErrorEvent) => {
    if (event.defaultPrevented || !isNodeProcessExiting(riftyProcess)) return;
    event.preventDefault();
    fatal(event.error);
  };
  browserGlobals().addEventListener('error', onUncaught);
  try {
    await drainProgramEntry(completion, {
      hasRef: () => portOpen() || portsHoldLoop() || awaitsStdin(riftyProcess),
    });
    return await exitNodeProcessAfterJobs(riftyProcess);
  } catch (error) {
    throw isNodeProcessExiting(riftyProcess) ? fatal(error) : error;
  } finally {
    browserGlobals().removeEventListener('error', onUncaught);
  }
}

async function waitForLivePort(
  port: number,
  owner: PortRegistrationOwner,
  children: ReturnType<typeof noCoiChildPorts>,
  completion: Promise<void>,
  timeoutMs: number,
  saveWrites: ResidentNodeEntryInput['saveWrites'],
  stderrWrite: typeof riftyProcess.stderr.write,
): Promise<StartedResidentNodeEntry> {
  let unsubscribe: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  // Its children live on until what it wrote is saved: a port of theirs is no server of this program.
  let over = false;
  // Storage that never answers must not hide the end.
  const saved = () =>
    saveWrites(
      new Promise((_, late) => {
        const error = new Error(
          `storage did not take what it wrote last within ${SAVE_LIMIT_MS} ms`,
        );
        hostSetTimeout(() => late(error), SAVE_LIMIT_MS);
      }),
    );
  const ownPorts = () => listPorts().filter((open) => isPortRegisteredBy(open, owner));
  const programPorts = () => [...new Set([...ownPorts(), ...children.list()])];
  const ended = rejectAtProcessEnd(
    completion,
    // Until it listens on the port asked for, the caller's limit ends the wait.
    () => !settled && ownPorts().length > 0,
    stderrWrite,
  );
  try {
    await new Promise<void>((resolve, reject) => {
      // A turn later: a port closed as it opened (the search for a free one) is not the server's.
      const look = () =>
        hostSetTimeout(() => {
          if (!over && programPorts().includes(port)) resolve();
        }, 0);
      const forget = children.watch(look);
      const own = onRegistryChange((changed, action, registeredOwner) => {
        if (action !== 'register' || changed !== port) return;
        if (registeredOwner === owner) look();
        else reject(portOwnershipError(port));
      });
      unsubscribe = () => {
        own();
        forget();
      };
      timer = hostSetTimeout(() => {
        const others = programPorts();
        const listens = others.length === 0 ? '' : ` (it listens on ${others.join(', ')})`;
        reject(
          new Error(
            `resident bin did not listen on port ${port} within ${timeoutMs}ms${listens}; startBin's startupTimeoutMs gives it longer`,
          ),
        );
      }, timeoutMs);
      ended.catch(async (end: unknown) => {
        if (settled) return;
        over = true;
        hostClearTimeout(timer);
        await saved();
        reject(residentEnd(end, port));
      });
      look();
      if (listPorts().includes(port) && !ownPorts().includes(port))
        reject(portOwnershipError(port));
    });
  } finally {
    settled = true;
    unsubscribe();
    if (timer !== undefined) hostClearTimeout(timer);
  }
  const exited = ended.catch(async (end: unknown) => {
    await saved();
    const { code, exitCode } = (end ?? {}) as { code?: unknown; exitCode?: unknown };
    if (code !== 'RIFTY_PROCESS_EXIT' || typeof exitCode !== 'number') throw end;
    return exitCode;
  });
  return { port, exited };
}

/** Own entry execution, causal port registration and live readiness settlement. */
export async function startResidentNodeEntry(
  input: ResidentNodeEntryInput,
): Promise<StartedResidentNodeEntry> {
  if (listPorts().includes(input.requestedPort)) {
    throw portInUseError(input.requestedPort);
  }
  const owner = Symbol('toolchain resident bin');
  const builtinOverrides = createNetBuiltinOverrides(owner);
  const process = riftyProcess as unknown as { argv: string[]; exitCode?: number };
  process.argv = [riftyProcess.execPath, input.entryPath, ...input.args];
  // ADR-0445: a reused in-process process starts unset and not exiting.
  resetNodeProcessExit(riftyProcess);
  // No program follows this one: a start that fails closes the Worker, a live one keeps it.
  forgetSharedRealm();
  setProcessCwd(input.cwd);
  const stderrWrite = riftyProcess.stderr.write;
  const children = noCoiChildPorts();
  const completion = runNodeEntry({
    vfs: input.vfs,
    entryPath: input.entryPath,
    cwd: input.cwd,
    bin: true,
    ...(input.twinSubstitution ? { twinSubstitution: input.twinSubstitution } : {}),
    createLoader: (vfs, options) =>
      createModuleLoaderWithBuiltinOverrides(vfs, options, builtinOverrides),
  });
  return waitForLivePort(
    input.requestedPort,
    owner,
    children,
    completion,
    input.timeoutMs ?? LISTEN_LIMIT_MS,
    input.saveWrites,
    stderrWrite,
  );
}
