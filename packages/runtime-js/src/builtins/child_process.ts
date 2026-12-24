/**
 * Node-compatible `node:child_process` (subset).
 *
 * Kernel ProcessHandles own identity, cwd and termination (ADR-0012).
 * The host supplies command lookup and sh (ADR-0595). A shell's nested
 * commands re-enter here through spawnUnder with private stdio pipes.
 */
import { createChildOutput } from '@riftydev/kernel/internal';

import { NotImplementedError } from '@riftydev/io';
import {
  type ProcessHandle,
  type ProcessIO,
  formatProcessSnapshot,
  globalProcessManager,
  readRootProcessSnapshot,
} from '@riftydev/kernel';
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
  normalizeExecFileArguments,
  validateExecFilePlatformOptions,
  validateExecFileString,
} from './child_process-exec-file-args.ts';
import { SameRealmStdinPipe, execScript } from './child_process-exec.ts';
import {
  type BufferedExecutionCallback,
  type BufferedExecutionOutput,
  collectChildProcessOutput,
  normalizeBufferedExecutionOptions,
} from './child_process-output.ts';
import { captureParent } from './child_process-owner.ts';
import { normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import { spawnLifetime } from './child_process-spawn-lifetime.ts';
import { execFileSync, spawnSync } from './child_process-spawn-sync.ts';
import { execSync } from './child_process-sync.ts';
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
import { nodeChildSpawnOptions } from './node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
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
  if (failure === 'ENOTDIR') {
    throw Object.assign(new Error('spawn ENOTDIR'), {
      errno: commandErrno('ENOTDIR'),
      code: 'ENOTDIR',
      syscall: 'spawn',
    });
  }
  return failedSpawn(
    commandStartError('spawn', file, args, 'ENOENT'),
    commandErrno('ENOENT'),
    stdio,
  );
}

function spawnProcess(
  launch: Launch,
  executable: string,
  args: string[],
  opts: SpawnOptions,
): ChildProcess {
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
  if (!node) return spawnCommand(launch, executable, args, opts, stdio, ipc);
  if (opts.__fork === true) {
    return spawnNodeEntry(
      launch,
      args,
      { ...opts, serialization },
      stdio,
      ipc,
      opts.__execArgv ?? [],
    );
  }
  const invocation = classifyNodeInvocation(args);
  switch (invocation.kind) {
    case 'entry':
      return spawnNodeEntry(
        launch,
        [invocation.arg, ...invocation.scriptArgs],
        { ...opts, serialization },
        stdio,
        ipc,
        invocation.execArgv ?? [],
      );
    case 'eval':
      return spawnNodeEval(invocation, opts, stdio, ipc);
    case 'version':
      return spawnHostProgram(launch, 'node', opts, stdio, ipc, async (io) => {
        io.stdout.write(`${NODE_PROCESS_IDENTITY.version}\n`);
        return { code: 0, signal: null };
      });
    case 'usageError':
      return spawnHostProgram(launch, 'node', opts, stdio, ipc, async (io) => {
        io.stderr.write(invocation.message);
        return { code: 9, signal: null };
      });
    case 'evalModulePrintError':
      return spawnHostProgram(launch, 'node', opts, stdio, ipc, async (io) => {
        io.stderr.write(
          'Error [ERR_EVAL_ESM_CANNOT_PRINT]: --print cannot be used with ESM input\n',
        );
        return { code: 1, signal: null };
      });
    case 'badOption':
      throw new NotImplementedError(
        'child_process.spawn.node-option',
        `node option ${invocation.flag} is not implemented by rifty's launcher`,
      );
    default:
      throw new NotImplementedError(
        `child_process.spawn.node-${invocation.kind}`,
        `node ${args.join(' ')}: this launch form is not implemented by rifty's launcher`,
      );
  }
}

/** A non-`node` command: the host executor's program, or Node's ENOENT/EACCES. */
function spawnCommand(
  launch: Launch,
  file: string,
  args: string[],
  opts: SpawnOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  const parent = activeChildProcessContext();
  const cwd = buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd;
  const env = snapshotChildEnvironment(opts.env, parent.env);
  // The child runs on the pairs its lookup saw: Node coerces each value once.
  const taken: SpawnOptions = { ...opts, env };
  const found = handed.get(opts) ?? lookupChildCommand(file, args, { cwd, env });
  if (found.kind === 'machine') {
    if (found.name === 'node') {
      return spawnProcess(launch, NODE_PROCESS_IDENTITY.execPath, args, {
        ...taken,
      });
    }
    return spawnHostProgram(launch, file, taken, stdio, ipc, machineProgram(found.name, args));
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
  return spawnHostProgram(launch, file, taken, stdio, ipc, found.run);
}

function spawnHostProgram(
  launch: Launch,
  file: string,
  opts: SpawnOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  run: ChildCommandProgram,
): ChildProcess {
  if (ipc !== null) {
    throw new NotImplementedError(
      'child_process.spawn.ipc-command',
      `an IPC channel to '${file}' is not wired; rifty carries IPC to node children only`,
    );
  }
  const parent = activeChildProcessContext();
  // An inherited fd 0: the program and its children read the parent's, each on its demand.
  const inherited = inheritedStdin(stdio.stdin);
  const proc = startHostCommand(
    file,
    run,
    {
      cwd: buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd,
      env: snapshotChildEnvironment(opts.env, parent.env),
      ppid: parent.pid,
      federated: parent.federated,
    },
    spawnFound(launch.builtin.spawn),
    HOST_PROGRAMS,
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

/** The programs of runtime-js a host program finds by name. */
const HOST_PROGRAMS = [...MACHINE_PROGRAMS, NODE_PROCESS_IDENTITY.execPath];

/** A host program's child, started as it found it. */
const spawnFound =
  (spawn: Launch['builtin']['spawn']): Parameters<typeof startHostCommand>[3] =>
  (ppid, file, argv, found, stdio, terminal) =>
    spawnUnder(ppid, file, argv, stdio, terminal, (f, a, o) => {
      handed.set(o, found);
      return spawn(f, a, o);
    });

/**
 * The parent's fd 0 failing (closed: EBADF) ends the program's input, as a node child's
 * (declared, ADR-0619). `startHostCommand` gives every read a signal.
 */
const inputOf = (inherited: InheritedStdin): ChildCommandStdinReader => ({
  read: (signal = new AbortController().signal, length = 64 * 1024) =>
    inherited.read(signal, length).catch(() => null),
});

/** This process as a program of its own (a sh file, ADR-0618): its stdio, its children under its pid. */
export function processCommandIo(): ChildCommandIo {
  const { pid, cwd, env } = activeChildProcessContext();
  const own = resolveWorkerStdio('inherit', activeProcessStdio(), false, false);
  const { stdout, stderr } = own;
  const stdin = inheritedStdin(own.stdin);
  const terminal = childTerminalOf(own);
  const host = terminal && hostTerminalStdio(terminal, () => pid);
  const start = spawnFound(child_process.spawn);
  return {
    cwd,
    env,
    ...(stdin ? { stdin: inputOf(stdin) } : {}),
    stdout: { write: (chunk) => void stdout!.write(chunk) },
    stderr: { write: (chunk) => void stderr!.write(chunk) },
    spawn: (file, argv, found, stdio) =>
      start(pid, file, argv, found, stdio, host?.childTerminal(stdio)),
    programs: HOST_PROGRAMS,
    ...host?.stdio,
  };
}

/** A host program's child as it found it, by the options spawnUnder makes: out of a caller's reach. */
const handed = new WeakMap<SpawnOptions, ChildCommandFound>();

/** `node -e/-p <source>`, or the program on stdin: an eval launch on the routes that carry one. */
function spawnNodeEval(
  invocation: Extract<NodeInvocation, { readonly kind: 'eval' }>,
  opts: SpawnOptions,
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
      spawnNoCoiChild([...invocation.scriptArgs], {
        cwd: opts.cwd,
        env: opts.env,
        ipc: 'none',
        execArgv: [],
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
  const handle = kernelWorkers().spawnChild('node', [...invocation.scriptArgs], {
    cwd: opts.cwd,
    env: opts.env,
    ipc: 'none',
    ...(terminal ? { terminal: terminal.bootstrap } : {}),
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
    // Match the send() microtask boundary so accepted messages precede disconnect.
    child.once('disconnect', () => queueMicrotask(() => remote.inbound.emit('disconnect-request')));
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
  args: string[],
  opts: SpawnOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  execArgv: readonly string[],
): ChildProcess {
  const command = 'node';
  if (args[0] !== undefined && isSandboxToolchainRealm()) {
    return wrapNoCoiChild(
      spawnNoCoiChild(args, { cwd: opts.cwd, env: opts.env, ipc: ipc ?? 'none', execArgv }),
      ipc,
      stdio,
    );
  }
  if (args[0] !== undefined && nodeWorkerRouteAvailable()) {
    const terminal = childTerminalOf(stdio);
    const handle = kernelWorkers().spawnChild(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      ipc: ipc ?? 'none',
      execArgv,
      ...(terminal ? { terminal: terminal.bootstrap } : {}),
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
  opts: SpawnOptions,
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
  const env = snapshotChildEnvironment(opts.env, parent.env);
  const execution = buildChildExecutionPlan(
    parent.cwd,
    opts.cwd,
    command === 'node' ? args[0] : undefined,
  );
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
        command,
        args: resolvedArgs,
        opts: { ...opts, cwd: execution.cwd, env },
        io,
        ownHandle,
        inboundIpc: child.inboundIpc,
        stdoutPush: (chunk) => stdout.push(chunk),
        stderrPush: (chunk) => stderr.push(chunk),
        outboundMessages: child,
        stdinPipe,
        federated: parent.federated,
      });
    },
    parent.pid,
    nodeChildSpawnOptions(execution.cwd, parent.federated),
  );

  wiring.handle = handle;
  handle.on('stdout', (chunk) => stdout.push(chunk));
  handle.on('stderr', (chunk) => stderr.push(chunk));
  const child = new ChildProcess(childStart, handle, ipc, {
    receiver,
    stdin: stdinPipe.writable,
    stdout,
    stderr,
    expose: stdio.expose,
    slots: stdio.slots,
  });
  wiring.child = child;
  if (stdio.stdout) stdout.on('data', (chunk) => stdio.stdout?.write(chunk));
  if (stdio.stderr) stderr.on('data', (chunk) => stdio.stderr?.write(chunk));
  return child;
}

function machineProgram(name: string, args: readonly string[]): ChildCommandProgram {
  if (name === 'ps') {
    return async (io) => {
      io.stdout.write(renderPs(args));
      return { code: 0, signal: null };
    };
  }
  if (name === 'kill') {
    return async () => {
      runKill(args);
      return { code: 0, signal: null };
    };
  }
  throw new Error(`child_process: no machine program ${name}`);
}

function renderPs(args: readonly string[]): string {
  const output = formatProcessSnapshot(args, readRootProcessSnapshot());
  if (output !== null) return output;
  throw new NotImplementedError('child_process.ps', `unsupported ps form: ps ${args.join(' ')}`);
}

function runKill(args: readonly string[]): void {
  if (args.length !== 2 || args[0] !== '-USR2' || !/^[1-9]\d*$/u.test(args[1] ?? '')) {
    throw new NotImplementedError(
      'child_process.kill',
      `unsupported kill form: kill ${args.join(' ')}`,
    );
  }
  const code = globalProcessManager.signal(Number(args[1]), 'SIGUSR2');
  if (code !== 'ok') {
    const reason = code === 'ESRCH' ? 'No such process' : 'Operation not permitted';
    throw Object.assign(new Error(`kill: (${String(args[1])}) - ${reason}`), { code });
  }
}

export { ensureExecSyncHandlerInstalled } from './child_process-kernel.ts';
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
    } = normalizeSpawnCall(file, argsOrOptions, maybeOptions);
    const lifetime = spawnLifetime(opts);
    const child = spawnProcess(launch, executable, args, opts);
    Object.assign(child, { spawnfile: executable, spawnargs: [executable, ...args] });
    lifetime(child);
    return child;
  }

  // TODO(backlog: runtime-js/child-process-exec-options-not-node): the command unchecked; `uid`, `gid`,
  // `argv0` ignored; a `URL` cwd throws.
  function exec(
    cmd: string,
    optsOrCb?: ExecOptions | BufferedExecutionCallback,
    cb?: BufferedExecutionCallback,
  ): ChildProcess {
    const opts: ExecOptions = typeof optsOrCb === 'function' ? {} : (optsOrCb ?? {});
    const cbFinal = (typeof optsOrCb === 'function' ? optsOrCb : cb) ?? (() => {});
    const buffered = normalizeBufferedExecutionOptions(opts);

    // Node: the line runs in `/bin/sh -c` (or the named `shell`), never split here.
    const shell = typeof opts.shell === 'string' ? opts.shell : '/bin/sh';
    // Node's exec is execFile: spawn takes cwd, env, signal (never stdio); timeout and
    // killSignal are the collector's.
    const child = spawn(shell, ['-c', cmd], {
      cwd: opts.cwd ?? undefined,
      env: opts.env ?? undefined,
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
    validateExecFileString(file, 'file');
    if (file.length === 0) {
      throw Object.assign(new TypeError("The argument 'file' cannot be empty. Received ''"), {
        code: 'ERR_INVALID_ARG_VALUE',
      });
    }

    const normalized = normalizeExecFileArguments(argsOrOptions, optionsOrCallback, callback);
    for (let index = 0; index < normalized.args.length; index++) {
      validateExecFileString(normalized.args[index], `args[${index}]`);
    }
    validateExecFilePlatformOptions(normalized.options);
    const buffered = normalizeBufferedExecutionOptions(normalized.options);
    const child = spawn(file, normalized.args, {
      cwd: normalized.options.cwd ?? undefined,
      env: normalized.options.env ?? undefined,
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

  // TODO(backlog: runtime-js/child-process-fork-options-without-args): an options object or `null`
  // as the 2nd argument throws; Node reads `fork(modulePath[, args][, options])`.
  function fork(modulePath: string, args: string[] = [], opts: SpawnOptions = {}): ChildProcess {
    const execArgv = forkExecArgv(opts.execArgv);
    return spawn('node', [modulePath, ...args], { ...opts, __fork: true, __execArgv: execArgv });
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
