import {
  EventEmitter,
  NotImplementedError,
  SIGNALS,
  bytesToString,
  isBuiltinSpecifier,
  loadBuiltin,
  primordials,
} from '@riftydev/io';
import { enqueueMicrotask, queueMicrotask, runReport } from '@riftydev/io/internal';
import { globalProcessManager } from '@riftydev/kernel';
import { groupHooks } from '../internal/group-hooks.ts';
import { HostFunction } from '../internal/host-function.ts';
import { childIpcChannel, ipcDisconnected, sendNodeIpc } from '../internal/node-ipc-channel.ts';
import { NodeIpcInbox, hostSetTimeout, startNodeProcessIpc } from '../internal/node-ipc-inbox.ts';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { sameRealmLoader } from '../internal/same-realm-loader.ts';
import { rewriteScript } from '../module-loader/script-rewrite.ts';
import { javaScriptOf } from '../module-loader/typescript-source.ts';
import { sameRealmChild } from './child_process-child.ts';
import type { ExecScript, SameRealmBindings } from './child_process-exec.ts';
import { definePromisified } from './child_process-output.ts';
import { inProcess } from './child_process-owner.ts';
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
  terminateFatal,
} from './process-lifecycle-events.ts';
import { defineNodeProcessIdentity, defineNodeProcessRelease } from './process-own-identity.ts';
import { defineReallyExit } from './process-really-exit.ts';
import { makeStdioWriter } from './process-stdio-writer.ts';
import { processStreams } from './process-streams.ts';
import { installProcessWarnings } from './process-warnings.ts';
import { captureProcessStdio } from './stdio-fd-source.ts';
import timersModule, { createTimerScope, clearImmediate, timersPromises } from './timers.ts';
import utilModule, { childUtilModule } from './util.ts';

/** Given, not imported there: a module both sides import would be a chunk of its own in the start set. */
const bindings: SameRealmBindings = {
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
  realmLoader: () => sameRealmLoader,
  sendNodeIpc,
  SIGNALS,
  startNodeProcessIpc,
  syncMirror,
  terminateFatal,
  timersModule,
  timersPromises,
  utilModule,
};

/** What runs a child in its parent's thread; `undefined` until the first such child loads it. */
export let execScript: ExecScript | undefined;
export async function loadExecScript(): Promise<ExecScript> {
  try {
    const { sameRealmScript } = await import('./child_process-exec.ts');
    execScript ??= sameRealmScript(bindings);
    return execScript;
  } catch (cause) {
    throw new Error(
      `child_process: the runtime's file that runs a child in its parent's thread did not load; serve every file of the build beside the worker: ${String(cause)}`,
      { cause },
    );
  }
}
