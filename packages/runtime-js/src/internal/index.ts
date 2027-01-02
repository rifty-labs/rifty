export { createPkgCache } from '../module-loader/package-scope.ts';
export { resolveAsFileOrDir } from '../module-loader/resolver.ts';
export { bindPerformanceEvents } from '../builtins/perf_hooks.ts';
export {
  setRuntimeWorkerFsComposition,
  invalidateRuntimeWorkerModules,
} from './worker-fs-composition.ts';
export {
  assertProjectCommand,
  installNoCoiChildFsOwner,
  noCoiCaller,
  noCoiNpmFallback,
  noCoiNpmImageUrl,
  noCoiSandboxId,
  NO_COI_CHILD_NAME,
} from '../ipc/no-coi-child-transport.ts';
export { noCoiChildPorts } from '../ipc/no-coi-child-host.ts';
export {
  type NoCoiChildComposition,
  installNoCoiChildWorker,
} from '../ipc/no-coi-child-worker.ts';
export { installConsole } from '../repl/console.ts';
// Node's error text pieces, for host-side Node-shaped modules (isolate guest, ADR-0557 §6).
export { describeReceived, invalidArgTypeMessage } from './node-received.ts';
// Node's default `Error.prepareStackTrace` in a realm the host creates (ADR-0581).
export { installRealmStackHook } from './error-stack-hook.ts';
export { inspect } from '../repl/inspect.ts';
export { format } from '../builtins/util.ts';
export { openCommandHttp } from './command-http.ts';
export { openCommandStdio } from './command-stdio.ts';
export { awaitsStdin } from '../builtins/stdio-fd-source.ts';
export { setDefaultProcessOutputSink } from '../builtins/process-stdio-writer.ts';
// The runtime's own first terminal signal: identity, so a host cannot be fooled
// by a guest-thrown lookalike (isolate host, ADR-0557 §5).
export {
  beginNodeProcessNaturalExit,
  fatalReportText,
  fatalStatusAfterReport,
  isFatalExitSignal,
  readNodeProcessTerminal,
  terminateNodeProcess,
} from '../builtins/process-lifecycle-events.ts';
export { ownErrors } from './throw-place.ts';
export { captureTrapListeners } from './turn-events.ts';
export { exitNodeProcessAfterJobs, onNodeProcessEnd } from './event-loop-keepalive.ts';
export { handleRealmUncaughtError, handleRealmUnhandledRejection } from './realm-error-traps.ts';
export { captureInvocationEnvironment } from './loader-environment.ts';
export { captureHeldPorts } from './message-port-ref.ts';
export { captureSubmittedIo, hasIoRequest, untilNoIoRequest } from '../builtins/fs-io-submitted.ts';
export { captureDatagramSockets } from '../builtins/node-sockets/index.ts';
export { captureTimerBoundary, clearTimersSince } from '../builtins/timers.ts';
export { ref, trackPlatformTask, unref, wakeDrain } from './event-loop-keepalive.ts';
export { hostSetTimeout } from './node-ipc-inbox.ts';
export { installedProxyIdentity, proxyIdentity } from './proxy-identity.ts';
export { createRuntimeFs, splitSignal, untilAborted } from '../host-fs.ts';
export {
  projectPath,
  validateProjectOptions,
  validateCommandInput,
} from '../host-project-inputs.ts';
export {
  handleWorkerFsRequest,
  checkedRuntimeFsFlush,
  normalizeRuntimeFsPath,
  serializeRuntimeError,
} from '../worker-fs-rpc.ts';
export { spawnToolchainRuntime } from '../host.ts';
export { captureRuntimeStartupOptions } from './worker-startup-options.ts';
export { activeRefs, takeUnhandledRejection } from './event-loop-keepalive.ts';
export { forgetSharedRealm, markSharedRealm } from './pending-imports.ts';
export { isNodeProcessExiting, terminateFatal } from '../builtins/process-lifecycle-events.ts';
export { createModuleLoaderWithBuiltinOverrides } from '../module-loader/loader.ts';
export { captureNodeProcessGlobals, captureNodeProcessIdentity } from './node-process-globals.ts';
export {
  claimSandboxToolchainResidentTransition,
  releaseSandboxToolchainResidentTransition,
} from './sandbox-toolchain-realm.ts';
export type {
  RuntimeToolchain,
  ToolchainRuntimeController,
  RuntimeCommandCall,
  RuntimeCommandObserver,
  ToolchainRuntimeOptions,
} from '../host.ts';
export { SANDBOX_TOOLCHAIN_PROTOCOL } from '../protocol.ts';
export type {
  NoCoiCapability,
  ToolchainHostMessage,
  ToolchainActivationState,
  ToolchainInstallRequest,
  ToolchainOpenRequest,
  ToolchainSnapshotSource,
  ToolchainApplySnapshotRequest,
  ToolchainRequest,
  ToolchainRecoveryFile,
  ToolchainRecoveryLink,
  ToolchainRecoveryTimes,
  ToolchainResult,
  ToolchainResultValue,
  ToolchainRunBinRequest,
  ToolchainStartBinRequest,
  ToolchainRuntimeBinding,
  ToolchainWorkerMessage,
  FsOperation,
  ToolchainProjectOptions,
  ToolchainCommandInput,
  ToolchainCommandResult,
  RuntimeEffects,
} from '../protocol.ts';

export type { RuntimeProgressEvent, SnapshotProgress } from '../protocol.ts';
export { setFileBackedBlobScope } from '../builtins/fs-file-backed-blob.ts';
export {
  installWebAssemblyHold,
  maskSource,
  unmaskSource,
  wrapFunction,
  wrapMethod,
} from '../builtins/host-async-hold.ts';
export { bindNodeAborted } from '../builtins/util-aborted.ts';
export { ownForwardedStdin } from '../builtins/process-stdin-inherit.ts';
export {
  installInputStream,
  makeStdinReader,
  startTtyMode,
} from '../builtins/process-stdin-reader.ts';
// For realms that list their builtins (`../builtins/groups`): the public entries register them all.
export {
  parseBinLauncherTarget,
  runNodeEntry,
  type RunNodeEntryOptions,
} from '../builtins/node-entry.ts';
// A no-COI realm's program install (ADR-0622): `fetch` is the entry's part.
export {
  type NodeFetch,
  installWebAssemblyStreamingCeilings,
} from '../builtins/fetch-globals.ts';
export { installEventLoopKeepalive } from './realm-error-traps.ts';
export { installHostAsyncKeepalive } from '../builtins/host-async-keepalive.ts';
export { createModuleLoader } from '../module-loader/loader.ts';
// ADR-0631: the session's ESM transform store, guest client and wire frames.
export {
  ESM_STORE_GET,
  ESM_STORE_MAX_FRAME,
  ESM_STORE_MAX_RECORD,
  ESM_STORE_MIN_SOURCE,
  ESM_STORE_PART,
  ESM_STORE_PUT,
  type EsmTransformStore,
  createEsmTransformStoreClient,
  decodeEsmStorePut,
  encodeEsmStorePut,
} from '../module-loader/esm-transform-store.ts';
export { installGuestRealm } from './guest-realm.ts';
export { installRealmFunction } from '../module-loader/realm-function.ts';
// The loader's analysis of a template file, computed by the isolate host's template build (ADR-0572
// Corrections 2026-12-21; ESM plan precomputation pack v5).
export {
  type ModuleAnalysis,
  analyzeModule,
  planEsmModule,
} from '../module-loader/module-analysis.ts';
export type { EsmPlanRecord } from '../module-loader/esm-plan-record.ts';
export type { EsmTransformSource } from '../module-loader/esm-transform-cache.ts';
export { analysisTableLookup } from '../module-loader/analysis-table.ts';
export type { ModuleAnalysisLookup } from '../module-loader/resolved-module-read.ts';
export {
  installChildCommandExecutor,
  lookupChildCommand,
} from '../builtins/child_process-commands.ts';
export { groupHooks } from './group-hooks.ts';
export { installEngineMemoryUsage } from '../builtins/memory-usage.ts';
export { NODE_PROCESS_IDENTITY } from '../builtins/process-identity.ts';
export { installRuntimeJsFsHandlers } from '../ipc/fs-handlers.ts';
export {
  FS_METHODS,
  decodeFsWriteRangeRequest,
  encodeFsWriteRangeRequest,
} from '../ipc/fs-rpc-protocol.ts';
export {
  SyncRpcFsSync,
  installRemoteSyncFs,
} from '../ipc/sync-rpc-fs.ts';
export {
  type FsOpenForWrite,
  type ReadFileHeadSource,
  type WriteOpener,
  openForWrite,
  readFileHeadReplyOf,
} from '../ipc/fs-rpc-protocol.ts';
export {
  awaitDrain,
  drainProgramEntry,
  releaseNodeEvalDrainOwnership,
} from './event-loop-keepalive.ts';
export {
  NODE_REPL_GAP,
  classifyNodeInvocation,
  nodeInfoText,
  nodeEvalEntryOptions,
} from '../node-cli-invocation.ts';
export { RIFTY_ACCOUNT, RIFTY_LOGIN_ENV, RIFTY_TERMINAL_ENV } from '../builtins/account.ts';
export type { SerializedRuntimeError } from '../protocol.ts';
export type { SyncBinaryCall, SyncCall } from '../ipc/sync-rpc-fs.ts';
