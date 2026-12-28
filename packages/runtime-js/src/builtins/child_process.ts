/**
 * Node-compatible `node:child_process` (subset).
 *
 * Kernel ProcessHandles own identity, cwd and termination (ADR-0012).
 * The host supplies command lookup and sh (ADR-0595). A shell's nested
 * commands re-enter here through spawnUnder with private stdio pipes.
 */
import { assertGuestAlive, atGuestDeath, createChildOutput } from '@riftydev/kernel/internal';

import { NotImplementedError } from '@riftydev/io';
import { type ProcessHandle, type ProcessIO, globalProcessManager } from '@riftydev/kernel';
import { kernelWorkers } from '../internal/group-hooks.ts';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import {
  type NodeIpcSerialization,
  encodeNodeIpcMessage,
} from '../internal/node-ipc-serialization.ts';
import type { ChildLoaderOwner } from '../internal/same-realm-loader.ts';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import { spawnNoCoiChild } from '../ipc/no-coi-child-process.ts';
import {
  NODE_REPL_GAP,
  type NodeInvocation,
  classifyNodeInvocation,
} from '../node-cli-invocation.ts';
import { inspect } from '../repl/inspect.ts';
import { ChildProcess, childStart, failedSpawn } from './child_process-child.ts';
import {
  type ChildCommandFound,
  type ChildCommandIo,
  type ChildCommandProgram,
  type ChildCommandStdinReader,
  MACHINE_PROGRAMS,
  commandErrno,
  commandStartError,
  cwdStartFailure,
  lookupChildCommand,
  startHostCommand,
} from './child_process-commands.ts';
import {
  type ExecFileOptions,
  type ExecOptions,
  type SpawnOptions,
  type StartOptions,
  normalizeExecFileArguments,
  validateExecFilePlatformOptions,
} from './child_process-exec-file-args.ts';
import { SameRealmStdinPipe, execScript } from './child_process-exec.ts';
import { machineProgram, nodeAnswer } from './child_process-machine.ts';
import {
  accountStartFailure,
  validateChildArgv0,
  validateChildString,
} from './child_process-options.ts';
import {
  type BufferedExecutionCallback,
  type BufferedExecutionOutput,
  collectChildProcessOutput,
  normalizeBufferedExecutionOptions,
} from './child_process-output.ts';
import { captureParent } from './child_process-owner.ts';
import { forkArguments, normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import { spawnLifetime } from './child_process-spawn-lifetime.ts';
import { execFileSync, execSync, spawnSync } from './child_process-spawn-sync.ts';
import { hostTerminalStdio } from './child_process-terminal.ts';
import { spawnUnder } from './child_process-under.ts';
import {
  nodeWorkerRouteAvailable,
  spawnShFile,
  wrapWorkerChild,
} from './child_process-worker-route.ts';
import {
  activeChildProcessContext,
  activeGuestCwd,
  activeProcessStdio,
  childTerminalOf,
  forkExecArgv,
  forwardWorkerStdio,
  resolveWorkerStdio,
  snapshotChildEnvironment,
} from './child_process-worker.ts';
import { pushInto } from './node-callback.ts';
import { nodeChildSpawnOptions } from './node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
import { publicNodeProcess } from './process-public.ts';
import { type InheritedStdin, inheritedStdin } from './process-stdin-inherit.ts';
import { processStreams } from './process-streams.ts';

/**
 * `null` when the child may run. An absent `cwd` is the command's own ENOENT
 * (`spawn <file> ENOENT`, asynchronous); one that is not a directory, or passes
 * through a file, throws `spawn ENOTDIR` here, as Node's.
 */
function rejectedChildCwd(
  cwd: string,
  file: string,
  args: readonly string[],
  stdio: ReturnType<typeof resolveWorkerStdio>,
): ChildProcess | null {
  const failure = cwdStartFailure(cwd);
  if (failure === null) return null;
  if (failure === 'ENOTDIR') throw spawnRefusal('ENOTDIR');
  return failedSpawn(
    commandStartError('spawn', file, args, 'ENOENT'),
    commandErrno('ENOENT'),
    stdio,
  );
}

/** A start error Node throws from the call itself. */
function spawnRefusal(code: 'ENOTDIR' | 'EPERM' | 'EINVAL'): Error {
  return Object.assign(new Error(`spawn ${code}`), {
    errno: commandErrno(code),
    code,
    syscall: 'spawn',
  });
}

function spawnProcess(
  launch: Launch,
  executable: string,
  args: string[],
  opts: StartOptions,
): ChildProcess {
  assertGuestAlive();
  // `node` by name is found on `PATH` (spawnCommand); fork skips the search.
  const node =
    executable === NODE_PROCESS_IDENTITY.execPath ||
    (executable === 'node' && opts.__fork === true);
  const stdio = resolveWorkerStdio(
    opts.stdio,
    activeProcessStdio(),
    opts.__fork === true,
    opts.silent === true,
  );
  // Node validates it after stdio, with or without an IPC channel.
  const serialization = validateSerialization(opts.serialization);
  const ipc = stdio.ipc ? serialization : null;
  if (opts.cwd !== undefined) {
    // Only an explicitly requested directory is checked: an inherited cwd is
    // where the parent already runs, and Node does not re-validate it either.
    const requested = buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd;
    const rejected = rejectedChildCwd(requested, executable, args, stdio);
    if (rejected !== null) return rejected;
  }
  const refused = accountStartFailure(opts);
  if (refused !== null) throw spawnRefusal(refused);
  if (!node) return spawnCommand(launch, executable, args, opts, stdio, ipc);
  // A number is its text in the child's argv; `spawnargs` keeps what was given.
  const argv = Array.from(args, String);
  const fork = opts.__fork === true;
  const execArgv = opts.__execArgv ?? [];
  const words = fork ? [...execArgv, ...argv] : argv;
  // `execPath` too: `pkill -f 'node server.js'` finds it, as it does `/usr/bin/node server.js`.
  const command = ['node', ...words].join(' ');
  const invocation = classifyNodeInvocation(words);
  if (fork && invocation.kind !== 'entry') {
    // A line Node refuses: its child says so over fork's own stdio and channel, and exits 9.
    if (invocation.kind === 'usageError')
      return spawnNodeEntry(
        launch,
        command,
        argv,
        { ...opts, serialization },
        stdio,
        ipc,
        execArgv,
      );
    throw new NotImplementedError(
      'child_process.fork.execArgv',
      `node ${execArgv.map((token) => `'${token}'`).join(' ')}: no program file for the fork to run`,
    );
  }
  if (invocation.kind === 'entry') {
    return spawnNodeEntry(
      launch,
      command,
      [invocation.arg, ...invocation.scriptArgs],
      { ...opts, serialization },
      stdio,
      ipc,
      invocation.execArgv ?? [],
    );
  }
  if (invocation.kind === 'eval') return spawnNodeEval(command, invocation, opts, stdio, ipc);
  return spawnHostProgram(launch, command, opts, stdio, ipc, nodeAnswer(invocation));
}

/** A non-`node` command: the host executor's program, or Node's ENOENT/EACCES. */
function spawnCommand(
  launch: Launch,
  file: string,
  args: string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  const parent = activeChildProcessContext();
  const cwd = buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd;
  const env = snapshotChildEnvironment(opts.env, parent.env);
  // The child runs on the pairs its lookup saw: Node coerces each value once.
  const taken: StartOptions = { ...opts, env };
  const argv = Array.from(args, String);
  const command = [file, ...argv].join(' ');
  const found = handed.get(opts) ?? lookupChildCommand(file, argv, { cwd, env });
  if (found.kind === 'machine') {
    if (found.name === 'node') {
      return spawnProcess(launch, NODE_PROCESS_IDENTITY.execPath, argv, {
        ...taken,
      });
    }
    return spawnHostProgram(launch, command, taken, stdio, ipc, machineProgram(found.name, argv));
  }
  if (found.kind === 'error') {
    return failedSpawn(
      commandStartError('spawn', file, args, found.code),
      commandErrno(found.code),
      stdio,
    );
  }
  if (found.kind === 'node') {
    return spawnProcess(launch, NODE_PROCESS_IDENTITY.execPath, [...found.argv], {
      ...taken,
      cwd: found.cwd,
    });
  }
  if (
    found.kind === 'sh' &&
    ipc === null &&
    !isSandboxToolchainRealm() &&
    nodeWorkerRouteAvailable()
  )
    return spawnShFile(found.argv, taken, stdio);
  return spawnHostProgram(launch, command, taken, stdio, ipc, found.run);
}

function spawnHostProgram(
  launch: Launch,
  command: string,
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  run: ChildCommandProgram,
): ChildProcess {
  if (ipc !== null) {
    throw new NotImplementedError(
      'child_process.spawn.ipc-command',
      `an IPC channel to '${command}' is not wired; rifty carries IPC to node children only`,
    );
  }
  const parent = activeChildProcessContext();
  // An inherited fd 0: the program and its children read the parent's, each on its demand.
  const inherited = inheritedStdin(stdio.stdin);
  const proc = startHostCommand(
    command,
    run,
    {
      cwd: buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd,
      env: snapshotChildEnvironment(opts.env, parent.env),
      ppid: parent.pid,
      federated: parent.federated,
    },
    spawnFound(launch.builtin.spawn),
    childTerminalOf(stdio),
    inherited && inputOf(inherited),
  );
  const child = new ChildProcess(childStart, proc.handle, null, {
    ...proc,
    expose: stdio.expose,
    slots: stdio.slots,
  });
  forwardWorkerStdio(
    {
      ...(inherited ? {} : { stdin: () => proc.stdin }),
      stdout: () => proc.stdout,
      stderr: () => proc.stderr,
      once: proc.handle.once.bind(proc.handle),
    },
    stdio,
  );
  return child;
}

/** A host program's child, started as it found it. */
const spawnFound =
  (spawn: Launch['builtin']['spawn']): Parameters<typeof startHostCommand>[3] =>
  (ppid, file, argv, found, stdio, terminal) =>
    spawnUnder(
      ...[ppid, file, argv, stdio, terminal, found.kind === 'program' || found.kind === 'sh'],
      (f, a, o) => {
        handed.set(o, found);
        return spawn(f, a, o);
      },
    );

/**
 * The parent's fd 0 failing (closed: EBADF) ends the program's input, as a node child's
 * (declared, ADR-0619). `startHostCommand` gives every read a signal.
 */
const inputOf = (inherited: InheritedStdin): ChildCommandStdinReader => ({
  read: (signal = new AbortController().signal, length = 64 * 1024) =>
    inherited.read(signal, length).catch(() => null),
  ready: inherited.ready,
});

/** This process as a program of its own (a sh file, ADR-0618): its stdio, its children under its pid. */
export function processCommandIo(): ChildCommandIo {
  const { pid, cwd, env } = activeChildProcessContext();
  const own = resolveWorkerStdio('inherit', activeProcessStdio(), false, false);
  const { stdout, stderr } = own;
  const stdin = inheritedStdin(own.stdin);
  const host = hostTerminalStdio(childTerminalOf(own), () => pid);
  const start = spawnFound(child_process.spawn);
  // Dead of a signal, it starts nothing more; its programs have the signal too, and end first.
  const death = new AbortController();
  atGuestDeath(() => death.abort());
  const process = publicNodeProcess() as NodeJS.EventEmitter;
  let current: (() => void) | undefined;
  return {
    signal: death.signal,
    pid,
    listenInt(listener) {
      if (current) process.off('SIGINT', current);
      current = listener;
      if (current) process.on('SIGINT', current);
    },
    cwd,
    env,
    ...(stdin ? { stdin: inputOf(stdin) } : {}),
    stdout: { write: (chunk) => void stdout!.write(chunk) },
    stderr: { write: (chunk) => void stderr!.write(chunk) },
    spawn: (file, argv, found, stdio) =>
      start(pid, file, argv, found, stdio, host.childTerminal(stdio)),
    programs: [...MACHINE_PROGRAMS, NODE_PROCESS_IDENTITY.execPath],
    ...host.stdio,
  };
}

/** A host program's child as it found it, by the options spawnUnder makes: out of a caller's reach. */
const handed = new WeakMap<object, ChildCommandFound>();

/** `node -e/-p <source>`, or the program on stdin: an eval launch on the routes that carry one. */
function spawnNodeEval(
  command: string,
  invocation: Extract<NodeInvocation, { readonly kind: 'eval' }>,
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  if (ipc !== null) {
    throw new NotImplementedError('child_process.spawn.eval-ipc', 'an eval child has no IPC lane');
  }
  const terminal = childTerminalOf(stdio);
  if (invocation.fromStdin && terminal?.bootstrap.stdinIsTTY) {
    throw new NotImplementedError('child_process.spawn.node-repl', NODE_REPL_GAP);
  }
  const evaluation = {
    source: invocation.source,
    ...(invocation.fromStdin === undefined ? {} : { fromStdin: invocation.fromStdin }),
    print: invocation.print,
    execArgv: invocation.execArgv,
  };
  if (isSandboxToolchainRealm()) {
    return wrapNoCoiChild(
      spawnNoCoiChild(command, [...invocation.scriptArgs], {
        cwd: opts.cwd,
        env: opts.env,
        ipc: 'none',
        execArgv: [],
        terminal: terminal?.bootstrap,
        eval: evaluation,
      }),
      null,
      stdio,
    );
  }
  if (!nodeWorkerRouteAvailable()) {
    throw new NotImplementedError(
      'child_process.spawn.eval.same-realm',
      'a same-realm child runs scripts from files only; node -e/-p or a program on stdin needs a Worker route',
    );
  }
  const handle = kernelWorkers().spawnChild(command, [...invocation.scriptArgs], {
    cwd: opts.cwd,
    env: opts.env,
    ipc: 'none',
    terminal: terminal?.bootstrap,
    eval: evaluation,
  });
  return wrapWorkerChild(handle, null, stdio, terminal);
}

function wrapNoCoiChild(
  remote: ReturnType<typeof spawnNoCoiChild>,
  ipc: NodeIpcSerialization | null,
  stdio: ReturnType<typeof resolveWorkerStdio>,
): ChildProcess {
  const child = new ChildProcess(childStart, remote.handle, ipc, {
    ...remote,
    expose: stdio.expose,
    slots: stdio.slots,
  });
  child.inboundIpc.on('childMessage', (payload) =>
    remote.inbound.emit('send', encodeNodeIpcMessage(payload, ipc ?? 'json')),
  );
  if (ipc !== null) {
    child.inboundIpc.on('childDisconnect', () => remote.inbound.emit('disconnect-request'));
  }
  forwardWorkerStdio(
    {
      stdin: () => remote.stdin,
      stdout: () => remote.stdout,
      stderr: () => remote.stderr,
      once: remote.handle.once.bind(remote.handle),
    },
    stdio,
  );
  return child;
}

/** `node <entry> …args` (also fork's module): the realm's Worker, no-COI or same-realm route. */
function spawnNodeEntry(
  launch: Launch,
  command: string,
  args: string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  execArgv: readonly string[],
): ChildProcess {
  const terminal = childTerminalOf(stdio);
  if (args[0] !== undefined && isSandboxToolchainRealm()) {
    return wrapNoCoiChild(
      spawnNoCoiChild(command, args, {
        cwd: opts.cwd,
        env: opts.env,
        ipc: ipc ?? 'none',
        execArgv,
        terminal: terminal?.bootstrap,
      }),
      ipc,
      stdio,
    );
  }
  if (args[0] !== undefined && nodeWorkerRouteAvailable()) {
    const handle = kernelWorkers().spawnChild(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      ipc: ipc ?? 'none',
      execArgv,
      terminal: terminal?.bootstrap,
    });
    return wrapWorkerChild(handle, ipc, stdio, terminal);
  }
  if (execArgv.length > 0) {
    throw new NotImplementedError(
      'child_process.fork.execArgv.same-realm',
      'a same-realm child runs in its parent realm and cannot start with its own options',
    );
  }
  return spawnViaSameRealm(launch, command, args, opts, stdio, ipc);
}

function validateSerialization(value: unknown): NodeIpcSerialization {
  if (value === undefined || value === 'json' || value === 'advanced') return value ?? 'json';
  let inspected = inspect(value);
  if (inspected.length > 128) inspected = `${inspected.slice(0, 128)}...`;
  throw Object.assign(
    new TypeError(
      `The property 'options.serialization' must be one of: undefined, 'json', 'advanced'. Received ${inspected}`,
    ),
    { code: 'ERR_INVALID_ARG_VALUE' },
  );
}

function spawnViaSameRealm(
  launch: Launch,
  command: string,
  args: string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  const receiver = captureParent();
  const wiring: { handle?: ProcessHandle; child?: ChildProcess } = {};
  const { Duplex, Writable } = processStreams(receiver.process);
  const stdout = createChildOutput(Duplex);
  const stderr = createChildOutput(Duplex);
  const input = stdio.expose[0] ? 'pipe' : stdio.stdin ? 'inherit' : 'ignore';
  const stdinPipe = new SameRealmStdinPipe(Writable, receiver, input);
  const parent = activeChildProcessContext();
  const env = snapshotChildEnvironment(opts.env, parent.env, true);
  const execution = buildChildExecutionPlan(parent.cwd, opts.cwd, args[0]);
  const resolvedArgs =
    execution.entryPath === undefined ? args.slice() : [execution.entryPath, ...args.slice(1)];

  const handle = globalProcessManager.spawn(
    command,
    async (io: ProcessIO) => {
      const ownHandle = wiring.handle;
      const child = wiring.child;
      if (!ownHandle || !child) {
        throw new Error('child_process.spawn: wiring not populated before handler ran');
      }
      await execScript({
        parent: receiver,
        loaderOwner: launch.owner,
        childProcessBuiltin: launch.builtin,
        command: 'node',
        args: resolvedArgs,
        opts: { ...opts, cwd: execution.cwd, env },
        io,
        ownHandle,
        inboundIpc: child.inboundIpc,
        parentConnected: () => child.connected,
        stdoutPush: pushInto(stdout),
        stderrPush: pushInto(stderr),
        stdinPipe,
        federated: parent.federated,
      });
    },
    parent.pid,
    nodeChildSpawnOptions(execution.cwd, parent.federated),
  );

  wiring.handle = handle;
  const child = new ChildProcess(childStart, handle, ipc, {
    receiver,
    stdin: stdinPipe.writable,
    stdout,
    stderr,
    expose: stdio.expose,
    slots: stdio.slots,
  });
  wiring.child = child;
  for (const [name, source, target] of [
    ['stdout', stdout, stdio.stdout],
    ['stderr', stderr, stdio.stderr],
  ] as const) {
    // At once: both outputs can be one file, in the order the child wrote.
    handle.on(name, target ? (chunk) => target.write(chunk) : pushInto(source));
    if (target?.hold) source.once('close', target.hold());
  }
  return child;
}

export { execSync, execFileSync };

export const ChildProcess_ = ChildProcess;

type Launch = {
  owner: ChildLoaderOwner | undefined;
  builtin: ReturnType<typeof createChildProcessBuiltin>;
};

/** Retained spawn, fork and shell redispatch keep the loader that supplied them. */
export function createChildProcessBuiltin(owner?: ChildLoaderOwner) {
  /**
   * Node's `spawn`: `shell` runs the joined line through `/bin/sh -c`; `node`
   * (or `process.execPath`) starts a Node child per its parsed argv; any other
   * command is what the host's executor finds (child_process-commands.ts).
   */
  function spawn(
    file: string,
    argsOrOptions?: readonly string[] | SpawnOptions | null,
    maybeOptions?: SpawnOptions,
  ): ChildProcess {
    const {
      file: executable,
      args,
      options: opts,
    } = normalizeSpawnCall(file, argsOrOptions, maybeOptions, false);
    const lifetime = spawnLifetime(opts);
    const child = spawnProcess(launch, executable, args, opts);
    const spawnargs = [executable, ...(opts.__execArgv ?? []), ...args];
    Object.assign(child, { spawnfile: executable, spawnargs });
    lifetime(child);
    return child;
  }

  function exec(
    cmd: string,
    optsOrCb?: ExecOptions | BufferedExecutionCallback,
    cb?: BufferedExecutionCallback,
  ): ChildProcess {
    validateChildString(cmd, 'command');
    const opts: ExecOptions = typeof optsOrCb === 'function' ? {} : (optsOrCb ?? {});
    const cbFinal = (typeof optsOrCb === 'function' ? optsOrCb : cb) ?? (() => {});
    // As Node: checked here, never handed to spawn.
    validateChildArgv0(opts);
    const buffered = normalizeBufferedExecutionOptions(opts);

    // Node's exec is execFile with a `shell`: spawn takes cwd, env, uid, gid, signal (never
    // stdio); timeout and killSignal are the collector's.
    const child = spawn(cmd, [], {
      shell: typeof opts.shell === 'string' ? opts.shell : true,
      cwd: opts.cwd,
      env: opts.env ?? undefined,
      uid: opts.uid,
      gid: opts.gid,
      signal: opts.signal,
    });
    collectChildProcessOutput(child, cmd, [], buffered, cbFinal);
    return child;
  }

  function execFile(
    file: string,
    argsOrOptions?: string[] | ExecFileOptions | BufferedExecutionCallback | null,
    optionsOrCallback?: ExecFileOptions | BufferedExecutionCallback | null,
    callback?: BufferedExecutionCallback | null,
  ): ChildProcess {
    const normalized = normalizeExecFileArguments(argsOrOptions, optionsOrCallback, callback);
    validateExecFilePlatformOptions(normalized.options);
    const buffered = normalizeBufferedExecutionOptions(normalized.options);
    const child = spawn(file, normalized.args, {
      cwd: normalized.options.cwd,
      env: normalized.options.env ?? undefined,
      uid: normalized.options.uid,
      gid: normalized.options.gid,
      shell: normalized.options.shell ?? undefined,
      signal: normalized.options.signal,
    });
    collectChildProcessOutput(
      child,
      file,
      normalized.args,
      buffered,
      normalized.callback ?? undefined,
    );
    return child;
  }

  const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom');
  type ExecPromiseResult = {
    readonly stdout: BufferedExecutionOutput;
    readonly stderr: BufferedExecutionOutput;
  };
  type ExecPromise = Promise<ExecPromiseResult> & { child: ChildProcess };

  /** Node's `customPromiseExecFunction`: what `util.promisify(exec)` and `(execFile)` return. */
  function definePromisified(name: string, original: unknown): void {
    const invoke = original as (...args: unknown[]) => ChildProcess;
    const promisified = (...args: unknown[]): ExecPromise => {
      let resolvePromise!: (value: ExecPromiseResult) => void;
      let rejectPromise!: (reason: unknown) => void;
      const promise = new Promise<ExecPromiseResult>((resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;
      }) as ExecPromise;
      try {
        promise.child = invoke(
          ...args,
          (
            error: Error | null,
            stdout: BufferedExecutionOutput,
            stderr: BufferedExecutionOutput,
          ) => {
            if (error !== null) {
              Object.assign(error, { stdout, stderr });
              rejectPromise(error);
              return;
            }
            resolvePromise({ stdout, stderr });
          },
        );
      } catch (error) {
        // Node's gives a promise past its argument checks: a launch's refusal (an uncomposed shell,
        // goal I5) is its rejection; argument errors still throw.
        if (!(error instanceof NotImplementedError)) throw error;
        rejectPromise(error);
        // Node's always sets `child`: here its read throws the refusal, by name.
        Object.defineProperty(promise, 'child', {
          get() {
            throw error;
          },
          enumerable: true,
          configurable: true,
        });
      }
      return promise;
    };
    Object.defineProperty(promisified, 'name', { value: name });
    Object.defineProperty(invoke, PROMISIFY_CUSTOM, { enumerable: false, value: promisified });
  }
  definePromisified('exec', exec);
  definePromisified('execFile', execFile);

  function fork(
    modulePath: string | URL,
    args?: readonly string[] | SpawnOptions | null,
    options?: SpawnOptions,
  ): ChildProcess {
    const call = forkArguments(modulePath, args, options);
    const execArgv = forkExecArgv(call.options.execArgv);
    return spawn('node', call.args, {
      ...call.options,
      shell: false,
      __fork: true,
      __execArgv: execArgv,
    });
  }

  const builtin = {
    spawn,
    spawnSync,
    execFileSync,
    exec,
    execFile,
    fork,
    execSync,
    ChildProcess: ChildProcess_,
  };
  // Shell redispatch and child startup use the private methods even after a guest patches exports.
  const launch = { owner, builtin };
  return { ...builtin };
}

const child_process = createChildProcessBuiltin();
// Keep the factory's function names free for Vite to preserve in guest stacks.
const {
  spawn: defaultSpawn,
  exec: defaultExec,
  execFile: defaultExecFile,
  fork: defaultFork,
} = child_process;
export {
  defaultSpawn as spawn,
  defaultExec as exec,
  defaultExecFile as execFile,
  defaultFork as fork,
};
export default child_process;
