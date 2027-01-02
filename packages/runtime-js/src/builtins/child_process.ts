/**
 * Node-compatible `node:child_process` (subset).
 *
 * Kernel ProcessHandles own identity, cwd and termination (ADR-0012).
 * The host supplies command lookup and sh (ADR-0595). A shell's nested
 * commands re-enter here through spawnUnder with private stdio pipes.
 */
import { assertGuestAlive, atGuestDeath, createChildOutput } from '@riftydev/kernel/internal';

import { NotImplementedError, type Readable } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { type ProcessHandle, type ProcessIO, globalProcessManager } from '@riftydev/kernel';
import { kernelWorkers } from '../internal/group-hooks.ts';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import {
  type NodeIpcSerialization,
  encodeNodeIpcMessage,
} from '../internal/node-ipc-serialization.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../internal/node-validators.ts';
import type { ChildLoaderOwner } from '../internal/same-realm-loader.ts';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import { giveSpawnMethod } from '../internal/spawn-methods.ts';
import { spawnNoCoiChild } from '../ipc/no-coi-child-process.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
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
import { execScript } from './child_process-exec.ts';
import { machineProgram, nodeAnswer } from './child_process-machine.ts';
import {
  accountStartFailure,
  validateChildArgv0,
  validateChildString,
} from './child_process-options.ts';
import {
  type BufferedExecutionCallback,
  collectChildProcessOutput,
  definePromisified,
  normalizeBufferedExecutionOptions,
} from './child_process-output.ts';
import { captureParent } from './child_process-owner.ts';
import { SameRealmStdinPipe } from './child_process-same-realm-stdin.ts';
import { forkArguments, normalizeSpawnCall } from './child_process-spawn-arguments.ts';
import { spawnLifetime } from './child_process-spawn-lifetime.ts';
import {
  type ProcessSpawnOptions,
  environmentOf,
  spawnOptions,
} from './child_process-spawn-options.ts';
import { execFileSync, execSync, spawnSync } from './child_process-spawn-sync.ts';
import { type ChildTerminal, childOutputs, hostTerminalStdio } from './child_process-terminal.ts';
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
  child: ChildProcess,
  cwd: string,
  file: string,
  args: readonly string[],
  stdio: ReturnType<typeof resolveWorkerStdio>,
): number | null {
  const failure = cwdStartFailure(cwd);
  if (failure === null) return null;
  if (failure === 'ENOTDIR') throw spawnRefusal('ENOTDIR');
  return failedSpawn(
    child,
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

/** Starts `launch.child`; Node's `spawn` answer: 0, or the errno its `'error'` will report. */
function spawnProcess(
  launch: ChildLaunch,
  executable: string,
  args: string[],
  opts: StartOptions,
): number {
  assertGuestAlive();
  // `node` by name is found on `PATH` (spawnCommand).
  const node = executable === NODE_PROCESS_IDENTITY.execPath;
  const stdio = resolveWorkerStdio(opts.stdio, activeProcessStdio(), opts.__fork === true);
  // Node validates it after stdio, with or without an IPC channel.
  const serialization = validateSerialization(opts.serialization);
  const ipc = stdio.ipc ? serialization : null;
  if (opts.cwd !== undefined) {
    // Only an explicitly requested directory is checked: an inherited cwd is
    // where the parent already runs, and Node does not re-validate it either.
    const requested = buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd;
    const rejected = rejectedChildCwd(launch.child, requested, executable, args, stdio);
    if (rejected !== null) return rejected;
  }
  const refused = accountStartFailure(opts);
  if (refused !== null) throw spawnRefusal(refused);
  if (!node) return spawnCommand(launch, executable, args, opts, stdio, ipc);
  // A number is its text in the child's argv; `spawnargs` keeps what was given.
  const argv = Array.from(args, String);
  // `execPath` too: `pkill -f 'node server.js'` finds it, as it does `/usr/bin/node server.js`.
  const command = ['node', ...argv].join(' ');
  const invocation = classifyNodeInvocation(argv);
  if (opts.__fork && invocation.kind !== 'entry') {
    // A line Node refuses: its child says so over fork's own stdio and channel, and exits 9.
    if (invocation.kind === 'usageError')
      return spawnNodeEntry(launch, command, argv, opts, stdio, ipc, argv);
    throw new NotImplementedError(
      'child_process.fork.execArgv',
      `node ${argv.map((token) => `'${token}'`).join(' ')}: no program file for the fork to run`,
    );
  }
  if (invocation.kind === 'entry') {
    return spawnNodeEntry(
      launch,
      command,
      [invocation.arg, ...invocation.scriptArgs],
      opts,
      stdio,
      ipc,
      invocation.execArgv ?? [],
    );
  }
  if (invocation.kind === 'eval')
    return spawnNodeEval(launch, command, invocation, opts, stdio, ipc);
  return spawnHostProgram(launch, command, opts, stdio, ipc, nodeAnswer(invocation));
}

/** A non-`node` command: the host executor's program, or Node's ENOENT/EACCES. */
function spawnCommand(
  launch: ChildLaunch,
  file: string,
  args: string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): number {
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
      launch.child,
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
    return spawnShFile(launch.child, found.argv, taken, stdio);
  return spawnHostProgram(launch, command, taken, stdio, ipc, found.run);
}

function spawnHostProgram(
  launch: ChildLaunch,
  command: string,
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  run: ChildCommandProgram,
): number {
  if (ipc !== null) {
    throw new NotImplementedError(
      'child_process.spawn.ipc-command',
      `an IPC channel to '${command}' is not wired; rifty carries IPC to node programs only`,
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
    spawnFound(launch.start),
    childTerminalOf(stdio),
    inherited && inputOf(inherited),
  );
  launch.child[childStart](proc.handle, null, {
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
  return 0;
}

/** A host program's child, started as it found it. */
const spawnFound =
  (spawn: Launch['start']): Parameters<typeof startHostCommand>[3] =>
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
  const own = resolveWorkerStdio('inherit', activeProcessStdio(), false);
  const { stdout, stderr } = own;
  const stdin = inheritedStdin(own.stdin);
  const host = hostTerminalStdio(childTerminalOf(own), () => pid);
  const start = spawnFound(realmLaunch.start);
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
    programs: MACHINE_PROGRAMS,
    ...host.stdio,
  };
}

/** A host program's child as it found it, by the options spawnUnder makes: out of a caller's reach. */
const handed = new WeakMap<object, ChildCommandFound>();

/** `node -e/-p <source>`, or the program on stdin: an eval launch on the routes that carry one. */
function spawnNodeEval(
  launch: ChildLaunch,
  command: string,
  invocation: Extract<NodeInvocation, { readonly kind: 'eval' }>,
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): number {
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
      launch.child,
      spawnNoCoiChild(command, [...invocation.scriptArgs], {
        cwd: opts.cwd,
        env: opts.env,
        ipc: ipc ?? 'none',
        execArgv: [],
        terminal: terminal?.bootstrap,
        eval: evaluation,
      }),
      ipc,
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
    ipc: ipc ?? 'none',
    terminal: terminal?.bootstrap,
    eval: evaluation,
  });
  return wrapWorkerChild(launch.child, handle, ipc, stdio, terminal);
}

function wrapNoCoiChild(
  child: ChildProcess,
  remote: ReturnType<typeof spawnNoCoiChild>,
  ipc: NodeIpcSerialization | null,
  stdio: ReturnType<typeof resolveWorkerStdio>,
): number {
  // No process started. Report the named refusal with ENOSYS as the close status.
  if (remote instanceof NotImplementedError) return failedSpawn(child, remote, -38, stdio);
  child[childStart](remote.handle, ipc, {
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
  return 0;
}

/** `node <entry> …args` (also fork's module): the realm's Worker, no-COI or same-realm route. */
function spawnNodeEntry(
  launch: ChildLaunch,
  command: string,
  args: string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  execArgv: readonly string[],
): number {
  const terminal = childTerminalOf(stdio);
  if (args[0] !== undefined && isSandboxToolchainRealm()) {
    return wrapNoCoiChild(
      launch.child,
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
    return wrapWorkerChild(launch.child, handle, ipc, stdio, terminal);
  }
  if (execArgv.length > 0) {
    throw new NotImplementedError(
      'child_process.fork.execArgv.same-realm',
      'a same-realm child runs in its parent realm and cannot start with its own options',
    );
  }
  return spawnViaSameRealm(launch, command, args, opts, stdio, ipc, terminal);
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
  launch: ChildLaunch,
  command: string,
  args: string[],
  opts: StartOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
  terminal: ChildTerminal | undefined,
): number {
  const receiver = captureParent();
  const wiring: { handle?: ProcessHandle } = {};
  const { child } = launch;
  const { Duplex, Writable } = processStreams(receiver.process);
  const stdout = createChildOutput(Duplex);
  const stderr = createChildOutput(Duplex);
  // The one choice by sink (B44): an output the parent's program reads through 'pipe' keeps the child's order
  // and its early end; any other kind, one to come too, goes `main`'s way.
  const piped = {
    stdout: stdio.outputs.stdout === 'pipe',
    stderr: stdio.outputs.stderr === 'pipe',
  };
  // What a nested parent's reader throws is that process's: `deliverOutput` gives it to its owner.
  const into = (stream: Readable) =>
    receiver.owner ? bindFrame((chunk: unknown) => stream.push(chunk)) : pushInto(stream);
  const input = stdio.expose[0] ? 'pipe' : stdio.stdin ? 'inherit' : 'ignore';
  const stdinPipe = new SameRealmStdinPipe(Writable, receiver, input);
  const parent = activeChildProcessContext();
  const env = snapshotChildEnvironment(opts.env, parent.env);
  // Not run unmeasured, c8 would print an empty table; nor counted as its measured parent.
  if (env.NODE_V8_COVERAGE || coverage.process !== undefined)
    throw new NotImplementedError(
      'NODE_V8_COVERAGE',
      'a same-realm child runs in its parent realm and is not measured',
    );
  const execution = buildChildExecutionPlan(parent.cwd, opts.cwd, args[0]);
  const resolvedArgs =
    execution.entryPath === undefined ? args.slice() : [execution.entryPath, ...args.slice(1)];

  const handle = globalProcessManager.spawn(
    command,
    async (io: ProcessIO) => {
      const ownHandle = wiring.handle;
      if (!ownHandle) {
        throw new Error('child_process.spawn: wiring not populated before handler ran');
      }
      await execScript({
        parent: receiver,
        loaderOwner: launch.owner,
        childProcessBuiltin: launch.builtin,
        command: 'node',
        args: resolvedArgs,
        opts: { cwd: execution.cwd, env, ipc },
        io,
        ownHandle,
        inboundIpc: child.inboundIpc,
        parentConnected: () => child.connected,
        stdoutPush: piped.stdout ? into(stdout) : pushInto(stdout),
        stderrPush: piped.stderr ? into(stderr) : pushInto(stderr),
        stdinPipe,
        piped,
        outputs: childOutputs(terminal),
        federated: parent.federated,
      });
    },
    parent.pid,
    nodeChildSpawnOptions(execution.cwd, parent.federated),
  );

  wiring.handle = handle;
  child[childStart](handle, ipc, {
    receiver,
    stdin: stdinPipe.writable,
    stdout,
    stderr,
    expose: stdio.expose,
    slots: stdio.slots,
    piped: piped.stdout || piped.stderr,
  });
  for (const [name, source, target] of [
    ['stdout', stdout, stdio.stdout],
    ['stderr', stderr, stdio.stderr],
  ] as const) {
    if (piped[name]) {
      // Read in a turn of the parent's, behind its ticks, ahead of the child's end (B44).
      const read = into(source);
      handle.on(name, (chunk) => receiver.deliverOutput(() => read(chunk)));
      continue;
    }
    // At once: both outputs can be one file, in the order the child wrote.
    handle.on(name, target ? (chunk) => target.write(chunk) : pushInto(source));
    if (target?.hold) source.once('close', target.hold());
  }
  return 0;
}

export { execSync, execFileSync };

export const ChildProcess_ = ChildProcess;

type Launch = {
  owner: ChildLoaderOwner | undefined;
  builtin: ReturnType<typeof createChildProcessBuiltin>;
  /** Host's own `spawn` for a program it runs: another process, out of this one's patches. */
  start(file: string, args: string[], options: SpawnOptions): ChildProcess;
};
type ChildLaunch = Launch & { readonly child: ChildProcess };

/** What a module function's child keeps out of the options a program may see. */
interface Begun {
  readonly launch: Launch;
  readonly fork: boolean;
}
const begun = new WeakMap<ChildProcess, Begun>();
/** A failed start leaves no `pid` to tell it by. */
const started = new WeakSet<ChildProcess>();

/** Node's `ChildProcess.prototype.spawn(options)`: every module function starts its child through it. */
giveSpawnMethod(ChildProcess.prototype, {
  spawn: function (this: ChildProcess, options: ProcessSpawnOptions): number {
    validators.validateObject(options, 'options');
    validators.validateString(options.file, 'options.file');
    const { file, args: argv = [], envPairs, ...given } = options;
    if (!Array.isArray(argv)) throw new ERR_INVALID_ARG_TYPE('options.args', 'Array', argv);
    if (started.has(this))
      throw new NotImplementedError('child_process.ChildProcess.spawn', 'a second start of one');
    const { launch, fork } = begun.get(this) ?? { launch: realmLaunch, fork: false };
    begun.delete(this);
    started.add(this);
    const error = spawnProcess({ ...launch, child: this }, file, argv.slice(1), {
      ...given,
      env: environmentOf(envPairs),
      ...(fork ? { __fork: true } : {}),
    });
    Object.assign(this, { spawnfile: file, spawnargs: argv });
    return error;
  },
});

/** What Node's `execFile` hands to `spawn`, in its key order. */
const execSpawnOptions = (options: ExecFileOptions): SpawnOptions & ExecFileOptions => ({
  cwd: options.cwd,
  env: options.env ?? undefined,
  gid: options.gid,
  shell: options.shell ?? false,
  signal: options.signal,
  uid: options.uid,
  windowsHide: !!options.windowsHide,
  windowsVerbatimArguments: !!options.windowsVerbatimArguments,
});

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
    const call = normalizeSpawnCall(file, argsOrOptions, maybeOptions, false);
    const { __fork: fork = false, ...opts } = call.options;
    const lifetime = spawnLifetime(opts);
    const child = new ChildProcess();
    begun.set(child, { launch, fork });
    const { env } = activeChildProcessContext();
    child.spawn(spawnOptions(call.file, call.args, opts, env));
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
      ...execSpawnOptions(opts),
      shell: typeof opts.shell === 'string' ? opts.shell : true,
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
    const child = spawn(file, normalized.args, execSpawnOptions(normalized.options));
    collectChildProcessOutput(
      child,
      file,
      normalized.args,
      buffered,
      normalized.callback ?? undefined,
    );
    return child;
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
    const { stdio, silent } = call.options;
    const each = typeof stdio === 'string' ? stdio : silent ? 'pipe' : 'inherit';
    return spawn(NODE_PROCESS_IDENTITY.execPath, [...execArgv, ...call.args], {
      ...call.options,
      stdio: Array.isArray(stdio) ? stdio : [each, each, each, 'ipc'],
      shell: false,
      __fork: true,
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
  const launch: Launch = {
    owner,
    builtin,
    start(file, args, options) {
      const call = normalizeSpawnCall(file, args, options, false);
      const found = handed.get(options);
      if (found) handed.set(call.options, found);
      const child = new ChildProcess();
      spawnProcess({ ...launch, child }, call.file, call.args, call.options);
      Object.assign(child, { spawnfile: call.file, spawnargs: [call.file, ...call.args] });
      return child;
    },
  };
  realmLaunch ??= launch;
  return { ...builtin };
}

/** The first, of the realm's own `child_process`. */
let realmLaunch: Launch;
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
