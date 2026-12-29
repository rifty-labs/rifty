/**
 * Inner script-execution helper for `child_process.spawn`. Split out of
 * `child_process.ts` to keep that file under the ADR-0024 line budget.
 *
 * Owns the actual `new Function(...)` eval, the `__process` proxy passed to
 * the script (argv/env/stdout/stderr/optional IPC), and the exit-code
 * translation that the kernel `ProcessManager` needs (ENOENT-127,
 * `process.exit(N)`) — see `child_process.ts` for the outer wrapper.
 * `child_process-same-realm.ts` loads this file with the first such child: a host with kernel Workers starts none.
 */
import type { EventEmitter as Emitter, SignalName } from '@riftydev/io';
import type { ProcessHandle, ProcessIO } from '@riftydev/kernel';
import type { NodeIpcChannel } from '../internal/node-ipc-channel.ts';
import type { NodeIpcInbox as Inbox } from '../internal/node-ipc-inbox.ts';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import type { ChildLoaderOwner } from '../internal/same-realm-loader.ts';
import type { SameRealmParent } from './child_process-owner.ts';
import type { SameRealmStdinPipe } from './child_process-stdin-pipe.ts';
import type * as bootstrap from './process-bootstrap-identity.ts';
import type * as lifecycle from './process-lifecycle-events.ts';
import type * as identity from './process-own-identity.ts';

export interface ExecScriptArgs {
  parent: SameRealmParent;
  loaderOwner: ChildLoaderOwner | undefined;
  childProcessBuiltin: Record<string, unknown>;
  command: string;
  args: string[];
  opts: {
    cwd: string;
    env?: Record<string, string>;
    ipc: NodeIpcSerialization | null;
  };
  io: ProcessIO;
  ownHandle: ProcessHandle;
  inboundIpc: Emitter;
  /** Gives the listeners of `inboundIpc` what came while this file was loading. */
  replayInbound: () => void;
  /** The parent's end of the channel is open. */
  parentConnected: () => boolean;
  stdoutPush: (chunk: unknown) => void;
  stderrPush: (chunk: unknown) => void;
  stdinPipe: SameRealmStdinPipe;
  /** Trusted parent realm authority inherited by this logical child. */
  federated: boolean;
}

/** What it needs of the start bundle. */
export interface SameRealmBindings {
  readonly attachNodeProcessBootstrapIdentity: typeof bootstrap.attachNodeProcessBootstrapIdentity;
  readonly attachNodeProcessExit: typeof lifecycle.attachNodeProcessExit;
  readonly bytesToString: typeof import('@riftydev/io').bytesToString;
  readonly captureProcessStdio: typeof import('./stdio-fd-source.ts').captureProcessStdio;
  readonly catches: typeof import('./process-kill.ts').catches;
  readonly childDnsModule: typeof import('./null-net-stubs.ts').childDnsModule;
  readonly childIpcChannel: typeof import('../internal/node-ipc-channel.ts').childIpcChannel;
  readonly childOsModule: typeof import('./os.ts').childOsModule;
  readonly childUtilModule: typeof import('./util.ts').childUtilModule;
  readonly clearImmediate: typeof import('./timers.ts').clearImmediate;
  readonly closeFdsOf: typeof import('./fs-fd.ts').closeFdsOf;
  readonly coerceExitCode: typeof import('./process-exit-code.ts').coerceExitCode;
  readonly completeSubmittedIo: typeof import('./fs-io-submitted.ts').completeSubmittedIo;
  readonly Console: typeof import('./console.ts').Console;
  readonly consoleOfChild: typeof import('./console.ts').childConsole;
  readonly cpuUsage: typeof import('./cpu-usage.ts').cpuUsage;
  readonly createHttp2: typeof import('./null-net-stubs.ts').createHttp2;
  readonly createKill: typeof import('./process-kill.ts').createKill;
  readonly createPerfHooks: typeof import('./perf_hooks.ts').createPerfHooks;
  readonly createTimerScope: typeof import('./timers.ts').createTimerScope;
  readonly defineNodeProcessIdentity: typeof identity.defineNodeProcessIdentity;
  readonly defineNodeProcessRelease: typeof identity.defineNodeProcessRelease;
  readonly definePromisified: typeof import('./child_process-output.ts').definePromisified;
  readonly defineReallyExit: typeof import('./process-really-exit.ts').defineReallyExit;
  readonly dispatchUncaughtException: typeof lifecycle.dispatchUncaughtException;
  readonly dns: typeof import('./null-net-stubs.ts').dns;
  readonly emitSignal: typeof import('./process-kill.ts').emitSignal;
  readonly enqueueMicrotask: typeof import('@riftydev/io/internal').enqueueMicrotask;
  readonly enqueueTick: typeof import('./next-tick.ts').enqueueTick;
  readonly EventEmitter: typeof import('@riftydev/io').EventEmitter;
  readonly globalProcessManager: typeof import('@riftydev/kernel').globalProcessManager;
  readonly groupHooks: typeof import('../internal/group-hooks.ts').groupHooks;
  readonly HostFunction: typeof import('../internal/host-function.ts').HostFunction;
  readonly hostSetTimeout: typeof import('../internal/node-ipc-inbox.ts').hostSetTimeout;
  readonly Http2ServerRequest: typeof import('./null-net-stubs.ts').Http2ServerRequest;
  readonly inProcess: typeof import('./child_process-owner.ts').inProcess;
  readonly installProcessWarnings: typeof import('./process-warnings.ts').installProcessWarnings;
  readonly ipcDisconnected: typeof import('../internal/node-ipc-channel.ts').ipcDisconnected;
  readonly isBuiltinSpecifier: typeof import('@riftydev/io').isBuiltinSpecifier;
  readonly javaScriptOf: typeof import('../module-loader/typescript-source.ts').javaScriptOf;
  readonly loadBuiltin: typeof import('@riftydev/io').loadBuiltin;
  readonly makeStdioWriter: typeof import('./process-stdio-writer.ts').makeStdioWriter;
  readonly memoryUsage: typeof import('./memory-usage.ts').memoryUsage;
  readonly NODE_PROCESS_IDENTITY: typeof import('./process-identity.ts').NODE_PROCESS_IDENTITY;
  readonly NodeIpcInbox: typeof import('../internal/node-ipc-inbox.ts').NodeIpcInbox;
  readonly NodeProcessExit: typeof lifecycle.NodeProcessExit;
  readonly NotImplementedError: typeof import('@riftydev/io').NotImplementedError;
  readonly osModule: typeof import('./os.ts').default;
  readonly ownHrtime: typeof import('./process-hrtime.ts').ownHrtime;
  readonly patchPromiseForNextTick: typeof import('./next-tick.ts').patchPromiseForNextTick;
  readonly primordials: typeof import('@riftydev/io').primordials;
  readonly processStreams: typeof import('./process-streams.ts').processStreams;
  readonly publishPerformance: typeof import('./perf_hooks.ts').publishPerformance;
  readonly queueMicrotask: typeof import('@riftydev/io/internal').queueMicrotask;
  readonly rewriteScript: typeof import('../module-loader/script-rewrite.ts').rewriteScript;
  readonly runReport: typeof import('@riftydev/io/internal').runReport;
  readonly runtimeProxy: typeof import('../internal/proxy-identity.ts').runtimeProxy;
  readonly sameRealmCallbacks: typeof bootstrap.sameRealmCallbacks;
  readonly sameRealmChild: typeof import('./child_process-child.ts').sameRealmChild;
  /** Asked at each child: the loader entry gives it after this module's load. */
  readonly realmLoader: () => typeof import('../internal/same-realm-loader.ts').sameRealmLoader;
  readonly sendNodeIpc: typeof import('../internal/node-ipc-channel.ts').sendNodeIpc;
  readonly SIGNALS: typeof import('@riftydev/io').SIGNALS;
  readonly startNodeProcessIpc: typeof import('../internal/node-ipc-inbox.ts').startNodeProcessIpc;
  readonly syncMirror: typeof import('./fs-sync-mirror.ts').syncMirror;
  readonly terminateFatal: typeof lifecycle.terminateFatal;
  readonly timersModule: typeof import('./timers.ts').default;
  readonly timersPromises: typeof import('./timers.ts').timersPromises;
  readonly utilModule: typeof import('./util.ts').default;
}

type Listener = (...args: unknown[]) => void;

export type ExecScript = (a: ExecScriptArgs) => Promise<void>;

export function sameRealmScript({
  attachNodeProcessBootstrapIdentity,
  attachNodeProcessExit,
  bytesToString,
  captureProcessStdio,
  catches,
  childDnsModule,
  childIpcChannel,
  childOsModule,
  childUtilModule,
  clearImmediate,
  closeFdsOf,
  coerceExitCode,
  completeSubmittedIo,
  Console,
  consoleOfChild,
  cpuUsage,
  createHttp2,
  createKill,
  createPerfHooks,
  createTimerScope,
  defineNodeProcessIdentity,
  defineNodeProcessRelease,
  definePromisified,
  defineReallyExit,
  dispatchUncaughtException,
  dns,
  emitSignal,
  enqueueMicrotask,
  enqueueTick,
  EventEmitter,
  globalProcessManager,
  groupHooks,
  HostFunction,
  hostSetTimeout,
  Http2ServerRequest,
  inProcess,
  installProcessWarnings,
  ipcDisconnected,
  isBuiltinSpecifier,
  javaScriptOf,
  loadBuiltin,
  makeStdioWriter,
  memoryUsage,
  NODE_PROCESS_IDENTITY,
  NodeIpcInbox,
  NodeProcessExit,
  NotImplementedError,
  osModule,
  ownHrtime,
  patchPromiseForNextTick,
  primordials,
  processStreams,
  publishPerformance,
  queueMicrotask,
  rewriteScript,
  runReport,
  runtimeProxy,
  sameRealmCallbacks,
  sameRealmChild,
  realmLoader,
  sendNodeIpc,
  SIGNALS,
  startNodeProcessIpc,
  syncMirror,
  terminateFatal,
  timersModule,
  timersPromises,
  utilModule,
}: SameRealmBindings): ExecScript {
  /** Run a same-realm script; the kernel owns terminal publication and retirement. */
  async function execScript(a: ExecScriptArgs): Promise<void> {
    // Only an observed cancellation yields to the pre-abort tick and its queued
    // kill. A live fork must install its IPC listener before an immediate send.
    if (a.parent.abortPending) await new primordials.Promise<void>(enqueueMicrotask);
    if (a.io.signal.aborted) return a.stdinPipe.detach();
    let streamsClosed = false;
    const writeStdout = (chunk: string | Uint8Array): void => {
      if (!streamsClosed) a.parent.deliverInline(() => a.io.write('stdout', chunk));
    };
    const writeStderr = (chunk: string | Uint8Array): void => {
      if (!streamsClosed) a.parent.deliverInline(() => a.io.write('stderr', chunk));
    };
    const closeStreams = (): void => {
      if (streamsClosed) return;
      streamsClosed = true;
      a.parent.deliverInline(() => a.stdoutPush(null));
      a.parent.deliverInline(() => a.stderrPush(null));
    };
    let finished = false;
    const finish = (exitCode: number): void => {
      if (finished || a.ownHandle.exitCode !== null || a.ownHandle.signalCode !== null) return;
      finished = true;
      a.stdinPipe.detach();
      closeStreams();
      a.parent.run(() => a.io.complete(exitCode));
    };

    if (a.command !== 'node') {
      writeStderr(`spawn ${a.command} ENOENT\n`);
      finish(127);
      return;
    }
    const scriptPath = a.args[0];
    if (!scriptPath) {
      writeStderr('node: missing script\n');
      finish(1);
      return;
    }

    try {
      const store = syncMirror();
      const source = store.readFileBytesSync(scriptPath);
      const code = javaScriptOf(bytesToString(source, 'utf8'), scriptPath);
      patchPromiseForNextTick();
      let wakeLifecycle = (): void => {};
      const lifecycleWake = (): void => wakeLifecycle();
      const submitted = new Set<() => void>();
      const retired = () => finished || a.io.signal.aborted;
      const ownedChildren = new Set<object>();
      let childProcess!: Emitter & {
        argv: string[];
        env: Record<string, string>;
        platform: string;
        arch: string;
        versions: Record<string, string>;
        pid: number;
        ppid: number;
        stdin?: Emitter;
        nextTick: (fn: Listener, ...args: unknown[]) => void;
        _exiting?: boolean;
        stdout: { write(c: string): void };
        stderr: { write(c: string): void };
        cwd(): string;
        send?: (msg: unknown, ...rest: unknown[]) => boolean;
        disconnect?: () => void;
        connected?: boolean;
        channel?: NodeIpcChannel | null;
        kill: ReturnType<typeof createKill>;
        exit(code?: number): undefined;
      };
      const withChildProcess = <T>(run: () => T): T =>
        inProcess(childProcess, { process: childProcess, federated: a.federated }, run);
      const invokeGuest = (run: () => void): void => {
        if (retired()) return;
        withChildProcess(() => {
          try {
            run();
          } catch (error) {
            // Only this process's terminal is control flow. Guest errors can have any shape.
            if (life.terminal !== null && life.terminal === error) return;
            runReport(() => {
              const outcome = dispatchUncaughtException(
                error,
                'uncaughtException',
                childProcess,
                true,
              );
              if (outcome.kind === 'unhandled') terminateFatal(error, childProcess);
              if (outcome.kind === 'no-process') throw error;
            });
          } finally {
            lifecycleWake();
          }
        });
      };
      const timers = createTimerScope({ invoke: invokeGuest, wake: lifecycleWake, retired });
      const {
        setTimeout: localSetTimeout,
        clearTimeout: localClearTimeout,
        setInterval: localSetInterval,
        clearInterval: localClearInterval,
        setImmediate: localSetImmediate,
      } = timers;
      const onChildMessage = (message: unknown): void => inbox?.message(message);
      const holdsLoop = (): boolean =>
        !retired() &&
        (timers.refs > 0 ||
          ownedChildren.size > 0 ||
          a.stdinPipe.isActive() ||
          submitted.size > 0 ||
          (childProcess.connected === true && ipcHeld));
      const catchSignal = (signal: SignalName): boolean => {
        if (!catches(childProcess, signal)) return false;
        hostSetTimeout(() => {
          // As in Node, the loop does not wait for it: an idle process ends first.
          if (!holdsLoop()) return;
          invokeGuest(() => emitSignal(childProcess, signal));
        }, 0);
        return true;
      };
      a.io.onSignal(catchSignal);
      a.inboundIpc.on('childMessage', onChildMessage);
      let inbox: Inbox | undefined;
      const disconnected = (): void => {
        if (!childProcess.connected) return;
        childProcess.connected = false;
        childProcess.channel = null;
        inbox?.close();
        deferStdio(() => childProcess.emit('disconnect'));
        lifecycleWake();
      };
      const onParentDisconnect = (): void => inbox?.peerDisconnected(disconnected);
      a.inboundIpc.on('childDisconnect', onParentDisconnect);
      let stop!: () => void;
      const stopped = new Promise<void>((resolve) => {
        stop = resolve;
      });
      a.io.signal.addEventListener(
        'abort',
        () => {
          a.inboundIpc.off('childMessage', onChildMessage);
          a.inboundIpc.off('childDisconnect', onParentDisconnect);
          a.stdinPipe.detach();
          // A signal cancels pending turns. A normal exit already joined them.
          if (submitted.size) completeSubmittedIo(childProcess);
          closeFdsOf(sameRealmCallbacks(childProcess) as object);
          stop();
          timers.retire();
          closeStreams();
          lifecycleWake();
        },
        { once: true },
      );
      const childCwd = a.opts.cwd;
      const deferStdio = (callback: Listener, ...args: unknown[]) =>
        enqueueTick(callback, args, childProcess, invokeGuest);
      childProcess = Object.assign(new EventEmitter(), {
        argv: [NODE_PROCESS_IDENTITY.execPath, scriptPath, ...a.args.slice(1)],
        env: a.opts.env ?? {},
        platform: NODE_PROCESS_IDENTITY.platform,
        arch: NODE_PROCESS_IDENTITY.arch,
        // Own mutable copy (ADR-0150), read with the brand by Node detectors (ADR-0345).
        version: NODE_PROCESS_IDENTITY.version,
        versions: { ...NODE_PROCESS_IDENTITY.versions },
        pid: a.ownHandle.pid,
        ppid: a.ownHandle.ppid,
        memoryUsage,
        cpuUsage,
        hrtime: ownHrtime(),
        nextTick: deferStdio,
        argv0: NODE_PROCESS_IDENTITY.argv0,
        title: NODE_PROCESS_IDENTITY.title,
        execPath: NODE_PROCESS_IDENTITY.execPath,
        stdout: makeStdioWriter(
          { write: (bytes) => writeStdout(bytes) },
          1,
          false,
          { cols: 80, rows: 24 },
          deferStdio,
        ),
        stderr: makeStdioWriter(
          { write: (bytes) => writeStderr(bytes) },
          2,
          false,
          { cols: 80, rows: 24 },
          deferStdio,
        ),
        cwd: () => childCwd,
        kill: createKill({
          ownPid: () => a.ownHandle.pid,
          raise: (signal) => {
            a.ownHandle.signal(signal);
            // It ended: unwind the program, as its `exit()` does.
            if (retired()) life.reallyExit(128 + SIGNALS[signal]);
          },
          send: (pid, signal) => globalProcessManager.signal(pid, signal),
        }),
        exit(...args: unknown[]) {
          return life.exit(args.length > 0, args[0]);
        },
      });
      let status: number | undefined;
      const setStatus = (value: unknown) => {
        status = value == null ? undefined : coerceExitCode(value);
      };
      const life = new NodeProcessExit({
        process: childProcess,
        readExitCode: () => status,
        writeExitCode: setStatus,
        writeStderr,
        requestExit: (signal) => finish(signal.exitCode),
        hasExitControl: () => true,
        sealsExplicitExit: () => false,
        explicitExitSent: retired,
      });
      Object.defineProperty(childProcess, 'exitCode', {
        enumerable: true,
        get: () => status,
        set: setStatus,
      });
      attachNodeProcessExit(childProcess, life);
      defineReallyExit(childProcess, (code) => life.reallyExit(code));
      let ipcHeld = false;
      const serialization = a.opts.ipc;
      if (serialization !== null) {
        const holdIpc = (held: boolean) => () => {
          ipcHeld = held;
          lifecycleWake();
        };
        childProcess.connected = true;
        childProcess.channel = childIpcChannel(childProcess, {
          ref: holdIpc(true),
          unref: holdIpc(false),
        });
        const reads = new NodeIpcInbox(childProcess, deferStdio, (message) =>
          childProcess.emit('message', message, undefined),
        );
        reads.holdForProgram();
        inbox = reads;
        a.replayInbound();
        childProcess.send = (...args) =>
          sendNodeIpc(
            {
              owner: 'process',
              connected: childProcess.connected === true,
              serialization,
              peerClosed: !a.parentConnected(),
              post: (payload) => {
                // Not through the handle: an `exit()` in this turn retires it.
                queueMicrotask(() => a.inboundIpc.emit('parentMessage', payload));
              },
              tick: deferStdio,
              emitError: (error) => childProcess.emit('error', error),
            },
            args,
          );
        childProcess.disconnect = () => {
          if (!childProcess.connected) {
            childProcess.emit('error', ipcDisconnected());
            return;
          }
          // Read apart from the messages `send` accepted, as `peerDisconnected`.
          hostSetTimeout(() => a.ownHandle.emit('disconnect'), 0);
          disconnected();
        };
      }
      defineNodeProcessIdentity(childProcess);
      defineNodeProcessRelease(childProcess);
      installProcessWarnings(
        childProcess as unknown as Parameters<typeof installProcessWarnings>[0],
      );
      const { stream, fs, zlibCore, childWebStreams } = withChildProcess(() =>
        processStreams(childProcess, invokeGuest),
      );
      childProcess.stdin = a.stdinPipe.attach(deferStdio, stream.Duplex);
      captureProcessStdio(childProcess);
      const release = (identity: object) => {
        ownedChildren.delete(identity);
        lifecycleWake();
      };
      attachNodeProcessBootstrapIdentity(
        childProcess,
        {
          pid: a.ownHandle.pid,
          ppid: a.ownHandle.ppid,
        },
        {
          invoke: invokeGuest,
          wake: lifecycleWake,
          end: a.io.signal,
          submitted,
          timers,
          retired,
          holdsLoop,
          run: withChildProcess,
        },
      );
      const childConsole = consoleOfChild(childProcess.stdout, childProcess.stderr) as ReturnType<
        typeof consoleOfChild
      > & {
        Console: typeof Console;
      };
      childConsole.Console = Console;
      const trackOwnedChild = <T>(value: T, event: 'close' | 'exit'): T => {
        if ((typeof value !== 'object' || value === null) && typeof value !== 'function') {
          return value;
        }
        const candidate = value as {
          once?: (name: string, listener: (...args: unknown[]) => void) => unknown;
        };
        if (typeof candidate.once !== 'function') return value;
        const identity = value as object;
        ownedChildren.add(identity);
        const done = () => release(identity);
        const nested = event === 'close' ? sameRealmChild(identity) : undefined;
        if (nested?.receiver.owner) nested.reported(done);
        else candidate.once(event, done);
        lifecycleWake();
        return value;
      };
      const bindChildProcessBuiltin = (
        builtin: Record<string, unknown>,
      ): Record<string, unknown> => {
        const bound = { ...builtin };
        const forms = [
          'spawn',
          'exec',
          'execFile',
          'fork',
          'execSync',
          'execFileSync',
          'spawnSync',
        ];
        for (const name of forms) {
          const value = builtin[name];
          if (typeof value !== 'function') continue;
          // biome-ignore lint/complexity/useArrowFunction: Node's have a `prototype` and `new`.
          const form = function (...args: unknown[]) {
            const result = withChildProcess(() => Reflect.apply(value, undefined, args));
            return name.endsWith('Sync') ? result : trackOwnedChild(result, 'close');
          };
          bound[name] = Object.defineProperties(form, {
            name: { value: name },
            length: { value: value.length },
          });
          if (name === 'exec' || name === 'execFile') definePromisified(name, bound[name]);
        }
        return bound;
      };
      const perf = createPerfHooks(localSetImmediate, localSetInterval, childProcess);
      // Without the zlib group: the registry's (its absence, ADR-0621), as the loader gives it.
      const zlibGroup = groupHooks.zlib;
      let zlib: Record<string, unknown> | undefined;
      const getZlib = () => {
        zlib ??= zlibGroup
          ? zlibGroup(zlibCore, sameRealmCallbacks(childProcess))
          : (loadBuiltin('zlib') as Record<string, unknown>);
        return zlib;
      };
      const childWeb = childWebStreams(getZlib);
      // Its `constants` take a key of the program's.
      let http2: Record<string, unknown> | undefined;
      function entryRequire() {
        const overrides = new Map<string, Record<string, unknown>>([
          ['node:perf_hooks', perf.builtin],
          ['node:stream', stream],
          ['node:stream/promises', stream.promises],
          ['node:fs', fs],
          ['node:fs/promises', fs.promises as Record<string, unknown>],
          ['node:process', childProcess as unknown as Record<string, unknown>],
          ['node:console', childConsole as unknown as Record<string, unknown>],
          ['node:child_process', bindChildProcessBuiltin(a.childProcessBuiltin)],
        ]);
        // Only specialize the shipped builtins. Never read properties of the parent's live exports.
        if (loadBuiltin('dns') === dns) {
          const childDns = childDnsModule(withChildProcess);
          overrides.set('node:dns', childDns);
          overrides.set('node:dns/promises', childDns.promises);
        }
        if (loadBuiltin('os') === osModule) overrides.set('node:os', childOsModule(childProcess));
        if (loadBuiltin('util') === utilModule)
          overrides.set('node:util', childUtilModule(childProcess));
        if (loadBuiltin('timers') === timersModule)
          overrides.set('node:timers', {
            setTimeout: localSetTimeout,
            clearTimeout: localClearTimeout,
            setInterval: localSetInterval,
            clearInterval: localClearInterval,
            setImmediate: localSetImmediate,
            clearImmediate,
            queueMicrotask: enqueueMicrotask,
            get promises() {
              return timersPromises;
            },
          });
        const threads = groupHooks.workerThreads;
        if (threads !== undefined && loadBuiltin('worker_threads') === threads.module) {
          const ctor = runtimeProxy(threads.Worker, {
            construct(target, args, newTarget) {
              return trackOwnedChild(
                withChildProcess(() => Reflect.construct(target, args, newTarget)),
                'exit',
              );
            },
          });
          const childThreads = threads.create(ctor);
          if (childWeb) childThreads.MessageChannel = childGlobal.MessageChannel;
          overrides.set('node:worker_threads', childThreads);
        }
        if (childWeb) overrides.set('node:stream/web', childWeb);
        const builtins = {
          get(id: string) {
            if (
              id === 'node:http2' &&
              loadBuiltin('http2')?.Http2ServerRequest === Http2ServerRequest
            ) {
              http2 ??= createHttp2();
              return http2;
            }
            return id === 'node:zlib' && zlibGroup ? getZlib() : overrides.get(id);
          },
        };
        // Construct before entry, while the child's process and environment are active.
        const loader = a.loaderOwner
          ? a.loaderOwner(childCwd, builtins, childGlobal)
          : realmLoader()?.(store, childCwd, builtins, childGlobal);
        return (specifier: unknown): unknown => {
          if (typeof specifier !== 'string')
            throw new TypeError('require specifier must be a string');
          const id = specifier.startsWith('node:') ? specifier : `node:${specifier}`;
          const local = builtins.get(id);
          if (local || isBuiltinSpecifier(specifier))
            return loader ? loader.require(specifier) : (local ?? loadBuiltin(specifier));
          throw new NotImplementedError(
            'child_process.same-realm.require',
            `same-realm child cannot require non-builtin ${specifier}`,
          );
        };
      }
      const childGlobal = Object.create(globalThis) as Record<PropertyKey, unknown>;
      publishPerformance(childGlobal, perf.globals);
      Object.defineProperties(childGlobal, {
        process: {
          value: childProcess,
          enumerable: true,
          configurable: true,
          writable: true,
        },
        globalThis: { value: childGlobal, configurable: true },
        global: { value: childGlobal, configurable: true },
        self: { value: childGlobal, configurable: true },
        console: { value: childConsole, configurable: true, writable: true },
        setTimeout: { value: localSetTimeout, configurable: true },
        clearTimeout: { value: localClearTimeout, configurable: true },
        setInterval: { value: localSetInterval, configurable: true },
        clearInterval: { value: localClearInterval, configurable: true },
        setImmediate: { value: localSetImmediate, configurable: true },
        clearImmediate: { value: clearImmediate, configurable: true },
      });
      for (const [name, value] of Object.entries(childWeb ?? {}))
        Object.defineProperty(childGlobal, name, { value, writable: true, configurable: true });
      // Capture the receiving process even when called after an await.
      if (childWeb) {
        childGlobal.structuredClone = runtimeProxy(globalThis.structuredClone, {
          apply(target, receiver, args) {
            return withChildProcess(() =>
              Reflect.apply(target, receiver === childGlobal ? globalThis : receiver, args),
            );
          },
        });
        childGlobal.MessageChannel = runtimeProxy(globalThis.MessageChannel, {
          construct(target, args, newTarget) {
            return withChildProcess(() => Reflect.construct(target, args, newTarget));
          },
        });
      }
      const validatedFunction = new HostFunction(
        '__stdout_write',
        '__stderr_write',
        '__process',
        'process',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'globalThis',
        'global',
        'self',
        'require',
        `${code}\n//# sourceURL=${scriptPath}`,
      ) as (...args: unknown[]) => unknown;
      const createChildFunction = new HostFunction(
        'console',
        `{${Object.keys(perf.globals).join(',')}, CompressionStream, DecompressionStream, structuredClone, MessageChannel}`,
        `return (${rewriteScript(Function.prototype.toString.call(validatedFunction)).source});`,
      ) as (console: object, globals: object) => (...args: unknown[]) => unknown;
      const fn = createChildFunction(childConsole, childGlobal);
      let result: unknown;
      startNodeProcessIpc(childProcess);
      invokeGuest(() => {
        result = fn(
          writeStdout,
          writeStderr,
          childProcess,
          childProcess,
          localSetTimeout,
          localClearTimeout,
          localSetInterval,
          localClearInterval,
          localSetImmediate,
          clearImmediate,
          childGlobal,
          childGlobal,
          childGlobal,
          entryRequire(),
        );
      });
      try {
        await Promise.race([result, stopped]);
      } catch (error) {
        invokeGuest(() => {
          throw error;
        });
      }
      if (retired()) return;
      const drainGuestMicrotasks = (): Promise<void> =>
        new Promise((resolve) => hostSetTimeout(resolve, 0));
      await drainGuestMicrotasks();
      while (holdsLoop()) {
        await new Promise<void>((resolve) => {
          wakeLifecycle = resolve;
        });
        wakeLifecycle = () => {};
        if (!retired()) await drainGuestMicrotasks();
      }
      // A handled throw interrupts the natural 'exit' emission, not the final status read.
      invokeGuest(() => life.beginNatural());
      invokeGuest(() => life.terminateAsIs(0, true));
    } catch (err) {
      writeStderr(err instanceof Error ? `${err.stack ?? err.message}\n` : String(err));
      finish(1);
    }
  }
  return execScript;
}
