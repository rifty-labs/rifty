import {
  type PortRegistrationOwner,
  isPortRegisteredBy,
  listPorts,
  onRegistryChange,
} from '@riftydev/net';
import { createNetBuiltinOverrides } from '@riftydev/net/internal/builtins';
import {
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
} from '@riftydev/runtime-js/builtins/process';
import {
  type RunNodeEntryOptions,
  createModuleLoaderWithBuiltinOverrides,
  drainProgramEntry,
  exitNodeProcessNaturally,
  isNodeProcessExiting,
  readNodeProcessTerminal,
  runNodeEntry,
  terminateFatal,
} from '@riftydev/runtime-js/internal';
import type { FsSync } from '@riftydev/vfs';
import { declaredGapCause } from './declared-gap-cause.ts';

// The host's: Node's globals replace the realm's timers when they install, and those stop with the
// process, whose end this module reports.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);
const hostClearTimeout = globalThis.clearTimeout.bind(globalThis);

export interface ResidentNodeEntryInput {
  readonly vfs: FsSync;
  readonly cwd: string;
  readonly entryPath: string;
  readonly args: readonly string[];
  readonly twinSubstitution?: NonNullable<RunNodeEntryOptions['twinSubstitution']>;
  readonly requestedPort: number;
  /** Before the start rejects because the process ended (nothing of it runs any more). */
  readonly saveWrites: () => Promise<void>;
  readonly timeoutMs?: number;
}

export interface StartedResidentNodeEntry {
  readonly port: number;
  readonly completion: Promise<void>;
}

function portInUseError(port: number): Error {
  const error = new Error(`resident port ${port} is already in use`);
  Object.assign(error, { code: 'EADDRINUSE' });
  return error;
}

function portOwnershipError(port: number, live = false): Error {
  const error = new Error(
    live
      ? `resident port ${port} is not live for the selected installed bin`
      : `resident port ${port} was not registered by the selected installed bin`,
  );
  error.name = 'SandboxResidentPortOwnershipError';
  return error;
}

/** How a process that ended before it listened is reported; a declared gap stays the named throw. */
function residentEnd(end: unknown, port: number): unknown {
  const gap = declaredGapCause(end);
  if (gap !== null) return gap;
  const signal = end as { code?: unknown; exitCode?: unknown; cause?: unknown } | null;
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
  released: () => boolean,
): Promise<void> {
  const stderrWrite = riftyProcess.stderr.write;
  // Node prints and exits inside TriggerUncaughtException: to fd 2, not to a guest's `stderr.write`.
  const fatal = (error: unknown): unknown => {
    Reflect.set(riftyProcess.stderr, 'write', stderrWrite);
    return terminateFatal(error) ?? error;
  };
  // A callback's throw, once rifty's own listener found no process listener for it.
  const onUncaught = (event: ErrorEvent) => {
    if (event.defaultPrevented || !isNodeProcessExiting(riftyProcess)) return;
    if (readNodeProcessTerminal(riftyProcess) !== null) return;
    event.preventDefault();
    fatal(event.error);
  };
  globalThis.addEventListener('error', onUncaught);
  try {
    await drainProgramEntry(
      completion.catch((error: unknown) => {
        const dying =
          isNodeProcessExiting(riftyProcess) && readNodeProcessTerminal(riftyProcess) === null;
        throw dying && !released() ? fatal(error) : error;
      }),
      // The caller's limit ends the wait.
      { capMs: Number.POSITIVE_INFINITY, hasRef: portOpen, released },
    );
    if (!released()) exitNodeProcessNaturally(riftyProcess);
  } finally {
    globalThis.removeEventListener('error', onUncaught);
  }
}

async function waitForLivePort(
  port: number,
  owner: PortRegistrationOwner,
  completion: Promise<void>,
  timeoutMs: number,
  saveWrites: () => Promise<void>,
): Promise<void> {
  let unsubscribe: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  const ownPorts = () => listPorts().filter((open) => isPortRegisteredBy(open, owner));
  try {
    await new Promise<void>((resolve, reject) => {
      unsubscribe = onRegistryChange((changed, action, registeredOwner) => {
        if (action !== 'register' || changed !== port) return;
        if (registeredOwner === owner) resolve();
        else reject(portOwnershipError(port));
      });
      timer = hostSetTimeout(() => {
        const others = ownPorts();
        const listens = others.length === 0 ? '' : ` (it listens on ${others.join(', ')})`;
        reject(
          new Error(`resident bin did not listen on port ${port} within ${timeoutMs}ms${listens}`),
        );
      }, timeoutMs);
      rejectAtProcessEnd(
        completion,
        () => ownPorts().length > 0,
        () => settled,
      ).catch(async (end: unknown) => {
        if (settled) return;
        hostClearTimeout(timer);
        await saveWrites();
        reject(residentEnd(end, port));
      });
      if (isPortRegisteredBy(port, owner)) resolve();
      else if (listPorts().includes(port)) reject(portOwnershipError(port));
    });
    await Promise.resolve();
    if (!isPortRegisteredBy(port, owner)) throw portOwnershipError(port, true);
  } finally {
    settled = true;
    unsubscribe();
    if (timer !== undefined) hostClearTimeout(timer);
  }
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
  process.argv = ['node', input.entryPath, ...input.args];
  // ADR-0445: a reused in-process process starts unset and not exiting.
  resetNodeProcessExit(riftyProcess);
  setProcessCwd(input.cwd);
  const completion = runNodeEntry({
    vfs: input.vfs,
    entryPath: input.entryPath,
    cwd: input.cwd,
    bin: true,
    ...(input.twinSubstitution ? { twinSubstitution: input.twinSubstitution } : {}),
    createLoader: (vfs, options) =>
      createModuleLoaderWithBuiltinOverrides(vfs, options, builtinOverrides),
  });
  await waitForLivePort(
    input.requestedPort,
    owner,
    completion,
    input.timeoutMs ?? 10_000,
    input.saveWrites,
  );
  return { port: input.requestedPort, completion };
}
