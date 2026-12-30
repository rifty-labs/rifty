import { enqueueMicrotask, queueMicrotask, runReport } from '@riftydev/io/internal';
import { runtimeProxy } from '../internal/proxy-identity.ts';
/**
 * Inner script-execution helper for `child_process.spawn`. Split out of
 * `child_process.ts` to keep that file under the ADR-0024 line budget.
 *
 * Owns the actual `new Function(...)` eval, the `__process` proxy passed to
 * the script (argv/env/stdout/stderr/optional IPC), and the exit-code
 * translation that the kernel `ProcessManager` needs (ENOENT-127,
 * `process.exit(N)`) — see `child_process.ts` for the outer wrapper.
 */

import {
  type Duplex,
  EventEmitter,
  NotImplementedError,
  SIGNALS,
  type SignalName,
  type Writable,
  bytesToString,
  isBuiltinSpecifier,
  loadBuiltin,
  primordials,
  unpooledCopy,
} from '@riftydev/io';
import { type ProcessHandle, type ProcessIO, globalProcessManager } from '@riftydev/kernel';
import { afterBeforeExitTurns } from '../internal/event-loop-keepalive.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { HostFunction } from '../internal/host-function.ts';
import {
  type NodeIpcChannel,
  childIpcChannel,
  ipcDisconnected,
  sendNodeIpc,
} from '../internal/node-ipc-channel.ts';
import { NodeIpcInbox, startNodeProcessIpc } from '../internal/node-ipc-inbox.ts';
import type { NodeIpcSerialization } from '../internal/node-ipc-serialization.ts';
import { type ChildLoaderOwner, sameRealmLoader } from '../internal/same-realm-loader.ts';
import { rewriteScript } from '../module-loader/script-rewrite.ts';
import { javaScriptOf } from '../module-loader/typescript-source.ts';
import { sameRealmChild } from './child_process-child.ts';
import { definePromisified } from './child_process-output.ts';
import { type SameRealmParent, enterProcess, inProcess } from './child_process-owner.ts';
import { Console, childConsole as consoleOfChild } from './console.ts';
import { cpuUsage } from './cpu-usage.ts';
import { closeFdsOf } from './fs-fd.ts';
import { completeSubmittedIo } from './fs-io-submitted.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { memoryUsage } from './memory-usage.ts';
import { enqueueTick, patchPromiseForNextTick } from './next-tick.ts';
import { dns, Http2ServerRequest, childDnsModule, createHttp2 } from './null-net-stubs.ts';
import osModule, { childOsModule } from './os.ts';
import { createPerfHooks, publishPerformance } from './perf_hooks.ts';
import {
  attachNodeProcessBootstrapIdentity,
  sameRealmCallbacks,
} from './process-bootstrap-identity.ts';
import { coerceExitCode } from './process-exit-code.ts';
import { ownHrtime } from './process-hrtime.ts';
import { NODE_PROCESS_IDENTITY } from './process-identity.ts';
import { catches, createKill, emitSignal } from './process-kill.ts';
import {
  NodeProcessExit,
  attachNodeProcessExit,
  dispatchUncaughtException,
  emitProcessBeforeExit,
  terminateFatal,
} from './process-lifecycle-events.ts';
import { defineNodeProcessIdentity, defineNodeProcessRelease } from './process-own-identity.ts';
import { defineReallyExit } from './process-really-exit.ts';
import { stopStdinOnPause } from './process-stdin-reader.ts';
import { makeStdioWriter } from './process-stdio-writer.ts';
import { processStreams } from './process-streams.ts';
import { installProcessWarnings } from './process-warnings.ts';
import { captureProcessStdio } from './stdio-fd-source.ts';
import timersModule, { createTimerScope, clearImmediate, timersPromises } from './timers.ts';
import utilModule, { childUtilModule } from './util.ts';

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
  inboundIpc: EventEmitter;
  /** The parent's end of the channel is open. */
  parentConnected: () => boolean;
  stdoutPush: (chunk: unknown) => void;
  stderrPush: (chunk: unknown) => void;
  stdinPipe: SameRealmStdinPipe;
  /** Trusted parent realm authority inherited by this logical child. */
  federated: boolean;
}

type Listener = (...args: unknown[]) => void;

/** Fresh child_process socket pair on Linux Node 24.16.0. Measured by
 * same-realm-stdin-cancel.case.ts on either side of the first short write.
 * Admission is independent of the JS streams' high water marks. */
const PIPE_CAPACITY = 146_176;
type WriteDone = (error?: Error | null) => void;
const pipeError = (code: 'EPIPE' | 'ECANCELED') =>
  Object.assign(new Error(`write ${code}`), {
    code,
    errno: code === 'EPIPE' ? -32 : -125,
    syscall: 'write',
  });

/** Writable serializes requests. Only the current suffix still belongs to its writer. */
export class SameRealmStdinPipe {
  readonly writable: Writable;
  readonly #pending: Uint8Array[] = [];
  #remaining = PIPE_CAPACITY;
  #blocked?: { bytes: Uint8Array; done: WriteDone };
  #child?: Duplex;
  #schedule?: () => void;
  readonly #mode: 'pipe' | 'inherit' | 'ignore';
  #referenced = true;
  #reading = false;
  #ended = false;
  #detached = false;
  readonly #parent: SameRealmParent;

  constructor(
    Writable: typeof import('@riftydev/io').Writable,
    parent: SameRealmParent,
    mode: 'pipe' | 'inherit' | 'ignore',
  ) {
    this.#mode = mode;
    this.#ended = mode === 'ignore';
    this.#parent = parent;
    const tick = (parent.process as { nextTick(fn: () => void): void }).nextTick;
    this.writable = new Writable({
      emitClose: false,
      write: (chunk: Uint8Array, _encoding: string, done: WriteDone) => {
        if (this.#detached) return done(pipeError('EPIPE'));
        this.#admit(chunk, done);
        this.#schedule?.();
      },
      final: (done: WriteDone) => {
        this.#ended = true;
        this.#schedule?.();
        done();
      },
      destroy: (err: Error | null, done: WriteDone) => {
        this.#ended = true;
        const request = this.#blocked;
        this.#blocked = undefined;
        this.#schedule?.();
        done(err);
        tick(() => {
          request?.done(pipeError('ECANCELED'));
          tick(() => this.writable.emit('close'));
        });
      },
    } as unknown as ConstructorParameters<typeof Writable>[0]);
  }

  #admit(bytes: Uint8Array, done: WriteDone): void {
    const accepted = Math.min(bytes.byteLength, this.#remaining);
    if (accepted > 0) {
      this.#pending.push(unpooledCopy(bytes.subarray(0, accepted)));
      this.#remaining -= accepted;
    }
    if (accepted === bytes.byteLength) done();
    else this.#blocked = { bytes: bytes.subarray(accepted), done };
  }

  attach(tick: (run: () => void) => void, Duplex: typeof import('@riftydev/io').Duplex): Duplex {
    this.#schedule = () => {
      if (this.#reading) tick(() => this.#pump());
    };
    this.#child = new Duplex({
      writable: false,
      read: () => {
        if (this.#mode === 'inherit')
          throw new NotImplementedError('child_process.same-realm.stdin.inherit');
        this.#reading = true;
        this.#pump();
      },
    } as ConstructorParameters<typeof Duplex>[0]);
    const input = Object.assign(this.#child, { fd: 0 });
    if (this.#mode === 'ignore') return input;
    stopStdinOnPause(
      input,
      tick,
      () => this.#reading,
      () => {
        this.#reading = false;
      },
    );
    return Object.assign(input, {
      ref: () => {
        this.#referenced = true;
        return input;
      },
      unref: () => {
        this.#referenced = false;
        return input;
      },
    });
  }

  #pump(): void {
    const child = this.#child;
    if (!child || child.destroyed) return;
    while (this.#reading && this.#pending.length) {
      const head = this.#pending[0]!;
      const bytes = head.subarray(0, 65536);
      if (bytes.length === head.length) this.#pending.shift();
      else this.#pending[0] = head.subarray(bytes.length);
      this.#remaining += bytes.length;
      if (!child.push(bytes)) this.#reading = false;
      if (this.#detached || child.destroyed) return;
      const request = this.#blocked;
      if (request) {
        this.#blocked = undefined;
        this.#parent.deliverInline(() => this.#admit(request.bytes, request.done));
      }
    }
    if (this.#ended && this.#pending.length === 0) {
      this.#reading = false;
      child.push(null);
    }
  }

  detach(): void {
    this.#detached = true;
    this.#child = undefined;
    this.#pending.length = 0;
    this.#schedule = undefined;
    const request = this.#blocked;
    this.#blocked = undefined;
    if (request) this.#parent.deliverInline(() => request.done(pipeError('EPIPE')));
  }

  isActive(): boolean {
    return this.#referenced && this.#reading && !this.#ended && !this.#child?.destroyed;
  }
}

const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

/** Run a same-realm script; the kernel owns terminal publication and retirement. */
export async function execScript(a: ExecScriptArgs): Promise<void> {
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
    let childProcess!: EventEmitter & {
      argv: string[];
      env: Record<string, string>;
      platform: string;
      arch: string;
      versions: Record<string, string>;
      pid: number;
      ppid: number;
      stdin?: EventEmitter;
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
    let inbox: NodeIpcInbox | undefined;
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
    installProcessWarnings(childProcess as unknown as Parameters<typeof installProcessWarnings>[0]);
    const { stream, fs, zlibCore, childWebStreams } = withChildProcess(() =>
      processStreams(childProcess, invokeGuest, () =>
        enterProcess(childProcess, { process: childProcess, federated: a.federated }),
      ),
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
    const childConsole = consoleOfChild(childProcess.stdout, childProcess.stderr) as Console & {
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
    const bindChildProcessBuiltin = (builtin: Record<string, unknown>): Record<string, unknown> => {
      const bound = { ...builtin };
      const forms = ['spawn', 'exec', 'execFile', 'fork', 'execSync', 'execFileSync', 'spawnSync'];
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
        : sameRealmLoader?.(store, childCwd, builtins, childGlobal);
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
    ) as (console: Console, globals: object) => (...args: unknown[]) => unknown;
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
    // Node's run loop: drain, `'beforeExit'`, again while it left work or threw a handled error.
    for (let again = true; (again || holdsLoop()) && !retired(); ) {
      while (holdsLoop()) {
        await new Promise<void>((resolve) => {
          wakeLifecycle = resolve;
        });
        wakeLifecycle = () => {};
        if (!retired()) await drainGuestMicrotasks();
      }
      invokeGuest(() => {
        again = true; // a throw: Node's handled uncaught error holds the loop for one turn
        emitProcessBeforeExit();
        again = false;
      });
      await new Promise<void>((resolve) => afterBeforeExitTurns(resolve));
      again ||= holdsLoop();
      // A host turn, as the root's: a kill and the parent get theirs, a longer chain of jobs its end.
      await drainGuestMicrotasks();
    }
    // A handled throw interrupts the natural 'exit' emission, not the final status read.
    invokeGuest(() => life.beginNatural());
    invokeGuest(() => life.terminateAsIs(0, true));
  } catch (err) {
    writeStderr(err instanceof Error ? `${err.stack ?? err.message}\n` : String(err));
    finish(1);
  }
}
