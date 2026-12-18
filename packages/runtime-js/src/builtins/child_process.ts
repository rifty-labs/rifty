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
  getKernelDispatcher,
  getKernelWorkerUrl,
  globalProcessManager,
  isSabIpcSupported,
  readRootProcessSnapshot,
} from '@riftydev/kernel';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import {
  type NodeIpcSerialization,
  encodeNodeIpcMessage,
} from '../internal/node-ipc-serialization.ts';
import type { ChildLoaderOwner } from '../internal/same-realm-loader.ts';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import { installRuntimeJsExecSyncHandler } from '../ipc/handlers.ts';
import { spawnNoCoiChild } from '../ipc/no-coi-child-process.ts';
import { type NodeInvocation, classifyNodeInvocation } from '../node-cli-invocation.ts';
import { inspect } from '../repl/inspect.ts';
import { ChildProcess, childStart, failedSpawn, releaseOwnerLoop } from './child_process-child.ts';
import {
  type ChildCommandExit,
  type ChildCommandProgram,
  type ChildCommandStdio,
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
import {
  activeChildProcessContext,
  activeGuestCwd,
  activeProcessStdio,
  forkExecArgv,
  forwardWorkerStdio,
  resolveWorkerStdio,
  snapshotChildEnvironment,
  spawnWorkerChild,
  withChildParent,
} from './child_process-worker.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { nodeChildSpawnOptions } from './node-entry-runtime-config.ts';
import { getNodeEntryWorkerUrl } from './node-entry-url.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
import { ownForwardedStdin } from './process-stdin-inherit.ts';
import { processStreams } from './process-streams.ts';

// ADR-0011 phase 3 / ADR-0039: the runtime-js `'execSync'` handler. Kernel ships
// no default handlers after ADR-0039 — execSync is Node-API knowledge and lives
// here. Resolver reads from the VFS sync mirror so the SAB path and in-realm
// fallback share one source of truth; `null` for a missing script lets the
// handler surface a proper `ENOENT`.
//
// #26 PART B (perf): install is deferred out of the module body into a function
// invoked by the `child_process` builtin factory (builtins/index.ts), so cold
// start does no `getKernelDispatcher()` / `register` / runner-alloc work for
// programs that never require child_process. Safe because execSync (the only
// dispatch site, child_process-sync.ts) is reachable ONLY via this module's
// exports, so first-require install always precedes any execSync() call. Runs
// once because `loadBuiltin` caches the factory result; if the builtin is
// re-registered against a fresh dispatcher it reinstalls there — `register` is
// idempotent (replaces), preserving the old "install when the module comes up".

/** Install the runtime-js `'execSync'` handler on the current kernel dispatcher
 * (idempotent; #26 PART B — called by the child_process builtin factory). */
export function ensureExecSyncHandlerInstalled(): void {
  installRuntimeJsExecSyncHandler(getKernelDispatcher(), (path) => {
    const mirror = syncMirror();
    if (!mirror.existsSync(path)) return null;
    return mirror.readFileBytesSync(path);
  });
}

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
  // `node` by name is found on `PATH` (spawnCommand); fork and a found child skip the search.
  const node =
    executable === NODE_PROCESS_IDENTITY.execPath ||
    (executable === 'node' && (opts.__fork === true || opts.__found === true));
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
    case 'missing':
      return spawnNodeEntry(launch, args, { ...opts, serialization }, stdio, ipc, []);
    case 'eval':
      // Node 24: `-p` with no (or an empty) source reads the program from stdin.
      if (invocation.fromStdin === true) {
        throw new NotImplementedError(
          'child_process.spawn.node-print-stdin',
          `node ${args.join(' ')}: rifty's launcher does not read a --print program from stdin`,
        );
      }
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
  const found =
    opts.__found === true
      ? foundCommand(file, args, { cwd, env })
      : lookupChildCommand(file, args, { cwd, env });
  if (found.kind === 'machine') {
    if (found.name === 'node') {
      return spawnProcess(launch, NODE_PROCESS_IDENTITY.execPath, args, {
        ...taken,
        __found: true,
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
    return spawnProcess(launch, NODE_PROCESS_IDENTITY.execPath, [...found.argv], taken);
  }
  if (found.kind === 'sh') return spawnShFile(found.argv, taken, stdio, ipc);
  return spawnHostProgram(launch, file, taken, stdio, ipc, found.run);
}

/** A name a host program (sh, env) already found — a builtin `kill`, `/bin/ps`, `/bin/sh` — runs without a second search. */
function foundCommand(
  file: string,
  args: string[],
  at: Parameters<typeof lookupChildCommand>[2],
): ReturnType<typeof lookupChildCommand> {
  return (MACHINE_PROGRAMS as readonly string[]).includes(file)
    ? { kind: 'machine', name: file }
    : lookupChildCommand(`/bin/${file}`, args, at);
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
  const proc = startHostCommand(
    file,
    run,
    {
      cwd: buildChildExecutionPlan(activeGuestCwd(), opts.cwd).cwd,
      env: snapshotChildEnvironment(opts.env, parent.env),
      ppid: parent.pid,
      federated: parent.federated,
    },
    spawnUnder.bind(null, launch),
    [...MACHINE_PROGRAMS, NODE_PROCESS_IDENTITY.execPath],
  );
  const child = new ChildProcess(childStart, proc.handle, null, {
    ...proc,
    expose: stdio.expose,
    slots: stdio.slots,
  });
  forwardWorkerStdio(
    {
      stdin: () => proc.stdin,
      stdout: () => proc.stdout,
      stderr: () => proc.stderr,
      once: proc.handle.once.bind(proc.handle),
    },
    stdio,
  );
  return child;
}

/** `file <argv>` started by a host program as its own child (`ppid`), on piped stdio. */
function spawnUnder(
  launch: Launch,
  ppid: number,
  file: string,
  argv: readonly string[],
  stdio: ChildCommandStdio,
): Promise<ChildCommandExit> {
  const child = withChildParent(ppid, () =>
    launch.builtin.spawn(file, [...argv], {
      cwd: stdio.cwd,
      env: { ...stdio.env },
      stdio: 'pipe',
      __found: true,
    }),
  );
  releaseOwnerLoop(child);
  return new Promise((resolve) => {
    let inputStopped = false;
    const stopInput = (): void => {
      inputStopped = true;
    };
    // This pipe belongs to the shell, distinct from the launcher’s public stdin.
    const input = ownForwardedStdin(child.stdin, stopInput);
    child.once('exit', stopInput);
    const kill = (): void => {
      child.kill('SIGTERM');
    };
    stdio.signal?.addEventListener('abort', kill, { once: true });
    if (stdio.signal?.aborted === true) kill();
    child.stdout.on('data', (chunk) => stdio.stdout.write(chunk as Uint8Array));
    child.stderr.on('data', (chunk) => stdio.stderr.write(chunk as Uint8Array));
    void (async () => {
      const reader = stdio.stdin;
      while (reader && !inputStopped) {
        const chunk = await reader.read();
        if (inputStopped || chunk === null) break;
        input.write(chunk);
      }
      if (!inputStopped) input.end();
    })();
    let failed = false;
    child.once('error', (error) => {
      failed = true;
      stdio.stderr.write(`${file}: ${(error as Error).message}\n`);
    });
    child.once('close', (...[code, signal]: unknown[]) => {
      stopInput();
      stdio.signal?.removeEventListener('abort', kill);
      resolve(
        typeof signal === 'string'
          ? { code: null, signal }
          : // A child that never started is the shell's 127.
            { code: failed ? 127 : typeof code === 'number' ? code : 1, signal: null },
      );
    });
  });
}

/** `node -e/-p <source>`: an eval launch on the routes that carry one. */
function spawnNodeEval(
  invocation: Extract<NodeInvocation, { readonly kind: 'eval' }>,
  opts: SpawnOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  if (ipc !== null) {
    throw new NotImplementedError('child_process.spawn.eval-ipc', 'an eval child has no IPC lane');
  }
  const evaluation = {
    source: invocation.source,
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
      'a same-realm child runs scripts from files only; node -e/-p needs a Worker route',
    );
  }
  const handle = spawnWorkerChild('node', [...invocation.scriptArgs], {
    cwd: opts.cwd,
    env: opts.env,
    ipc: 'none',
    stdoutIsFile: stdio.stdout?.isFile,
    eval: evaluation,
  });
  return wrapWorkerChild(handle, null, stdio);
}

function nodeWorkerRouteAvailable(): boolean {
  return isSabIpcSupported() && getKernelWorkerUrl() !== null && getNodeEntryWorkerUrl() !== null;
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
  child.inboundIpc.on('signal', (signal) => remote.inbound.emit('signal', signal));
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

function wrapWorkerChild(
  handle: ProcessHandle,
  ipc: NodeIpcSerialization | null,
  stdio: ReturnType<typeof resolveWorkerStdio>,
): ChildProcess {
  if (handle.kind !== 'worker') throw new Error('child_process.spawn: expected Worker handle');
  const child = new ChildProcess(childStart, handle, ipc, {
    stdin: handle.stdin(),
    stdout: handle.stdout(),
    stderr: handle.stderr(),
    expose: stdio.expose,
    slots: stdio.slots,
  });
  forwardWorkerStdio(handle, stdio);
  return child;
}

/** `sh <file> …args` (ADR-0618): a Worker runs the file; its top-level `exec` becomes that process's program. */
function spawnShFile(
  argv: readonly string[],
  opts: SpawnOptions,
  stdio: ReturnType<typeof resolveWorkerStdio>,
  ipc: NodeIpcSerialization | null,
): ChildProcess {
  if (ipc !== null || isSandboxToolchainRealm() || !nodeWorkerRouteAvailable()) {
    throw new NotImplementedError(
      'child_process.sh.script-file',
      `sh ${argv.join(' ')}: a sh file runs in a COI Worker only, without an IPC channel`,
    );
  }
  const handle = spawnWorkerChild('sh', argv, {
    cwd: opts.cwd,
    env: opts.env,
    ipc: 'none',
    sh: true,
    stdoutIsFile: stdio.stdout?.isFile,
  });
  return wrapWorkerChild(handle, null, stdio);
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
    const handle = spawnWorkerChild(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      ipc: ipc ?? 'none',
      execArgv,
      stdoutIsFile: stdio.stdout?.isFile,
    });
    return wrapWorkerChild(handle, ipc, stdio);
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
  if (!globalProcessManager.kill(Number(args[1]), 'SIGUSR2')) {
    throw Object.assign(new Error(`kill: (${String(args[1])}) - No such process`), {
      code: 'ESRCH',
    });
  }
}

// `execSync` lives in `./child_process-sync.ts` to keep the SAB-vs-fallback
// branch with its helpers. Re-exported here for the public `child_process`
// surface.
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
  type ExecFilePromiseResult = {
    readonly stdout: BufferedExecutionOutput;
    readonly stderr: BufferedExecutionOutput;
  };
  type ExecFilePromise = Promise<ExecFilePromiseResult> & { child: ChildProcess };

  const promisifiedExecFile = (...args: unknown[]): ExecFilePromise => {
    let resolvePromise!: (value: ExecFilePromiseResult) => void;
    let rejectPromise!: (reason: unknown) => void;
    const promise = new Promise<ExecFilePromiseResult>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    }) as ExecFilePromise;
    const invoke = execFile as unknown as (...invokeArgs: unknown[]) => ChildProcess;
    promise.child = invoke(
      ...args,
      (error: Error | null, stdout: BufferedExecutionOutput, stderr: BufferedExecutionOutput) => {
        if (error !== null) {
          Object.assign(error, { stdout, stderr });
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
    return promise;
  };

  Object.defineProperty(promisifiedExecFile, 'name', { value: 'execFile' });
  Object.defineProperty(execFile, PROMISIFY_CUSTOM, {
    enumerable: false,
    value: promisifiedExecFile,
  });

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
