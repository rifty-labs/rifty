/**
 * `@riftydev/io` — shared primitives layer.
 *
 * Per ADR-0012, this package owns the Node-compatible primitives consumed by
 * `@riftydev/runtime-js`, `@riftydev/kernel`, and `@riftydev/net`:
 *   - `NotImplementedError` for loud, structured "not yet" stubs.
 *   - `EventEmitter`: Node v24.16.0's `lib/events.js`, generated (`events/`).
 *   - `Buffer` factory + per-instance method patching.
 *   - Stream primitives: `Readable`, `Writable`, `Duplex`, `Transform`,
 *     `PassThrough`, plus `pipeline` and `finished` helpers.
 *   - `node:` builtin registry (`registerBuiltin` / `loadBuiltin` /
 *     `isBuiltinSpecifier` / `listBuiltins`) — see ADR-0035.
 *   - Preview-protocol addressing primitives (`PREVIEW_PREFIX_RE`,
 *     `PREVIEW_LOCAL_HOST`, `synthesizePreviewUrl`, `parsePreviewPath`) —
 *     see ADR-0036.
 *   - `ProcessExit` and its numeric shell status (`shellCommandExitCode`).
 *
 * Higher layers re-export these through their Node-shape adapters (e.g.
 * `runtime-js/src/builtins/{events,buffer,stream}.ts`).
 */

export { NotImplementedError } from './errors.ts';
export {
  EventEmitter,
  captureEventEmitterListenerScope,
  kEnhanceStackBeforeInspector,
  retireEventEmitterListeners,
} from './event-emitter.ts';
export { bindNodeEventTarget, bindNodeEventsUtil, nodeEventsShared } from './events/bindings.ts';
export { installAbortSignalPatch, type AbortSignalPatch } from './abort-signal-patch.ts';
export {
  type Primordials,
  type SafeMapLike,
  primordials,
} from './primordials/node-primordials.ts';
export { bindNodeEventTargetSymbols, resistingOnceOptions } from './node-event-target-symbols.ts';
export {
  Buffer,
  getInspectMaxBytes,
  setInspectMaxBytes,
  isUtf8,
  isAscii,
  unpooledConcat,
  unpooledCopy,
  unpooledFromString,
} from './buffer.ts';
export { bufferConstants, kMaxLength, kStringMaxLength } from './buffer-limits.ts';
export { transcode } from './buffer-transcode.ts';
export {
  installTransferGuard,
  isMarkedAsUntransferable,
  markAsUntransferable,
} from './untransferable.ts';
export {
  kCloneable,
  kDisallowCloneAndTransfer,
  kTransferable,
  markAsUncloneable,
  markTransferMode,
  transferModeOf,
} from './transfer-mode.ts';
export type { Buffer as BufferType, BufferLike, Encoding } from './buffer.ts';
// ADR-0082: zero-copy bytes→string decode on the public surface. Lets text
// reads (e.g. runtime-js fs) skip the throwaway full-buffer Buffer.from copy.
export { decode as bytesToString } from './buffer-codec.ts';
// Node's `normalizeEncoding` name table + its ERR_UNKNOWN_ENCODING, for `string_decoder`.
export {
  normalizeEncoding,
  setEncodingNameFormat,
  setReceivedInspect,
  unknownEncodingError,
} from './buffer-codec.ts';
export type { CanonicalEncoding } from './buffer-codec.ts';
export {
  Readable,
  Writable,
  Duplex,
  Transform,
  PassThrough,
  Stream,
  pipeline,
  pipelinePromise,
  finished,
  compose,
  addAbortSignal,
  getDefaultHighWaterMark,
  setDefaultHighWaterMark,
  isReadable,
  isWritable,
  isErrored,
  isDisturbed,
  bindChildPipeCallback,
  pipeTask,
  rootStreamTick,
  type ReadableOptions,
  type ReadableFromWebOptions,
  type AsyncHelperOptions,
  type WritableOptions,
  type WritableFromWebOptions,
  type WriteChunk,
  type DuplexOptions,
  type DuplexFromWebOptions,
  type TransformOptions,
  createHostStreams,
  bindRootStreams,
  browserWebStreams,
} from './streams/host.ts';
// Node's lib/zlib.js on a core (`createNodeZlib`): `@riftydev/io/internal/zlib`, which only what
// composes zlib imports (ADR-0616); a value re-exported here would load beside the stream core.
export type { NodeZlibCore } from './streams/zlib.ts';
export {
  admitPool,
  admitTask,
  admitTick,
  deferPool,
  deferTask,
  deferTick,
  deferTickThenPool,
  setProcessEndingProbe,
} from './deferral.ts';
export {
  registerBuiltin,
  registerBuiltins,
  createHttpBuiltins,
  registerHttpBuiltinFactory,
  registerHttpTls,
  connectHttpTls,
  registerReadLines,
  readLinesInterface,
  delegatesDns,
  noteDnsLookup,
  isBuiltinSpecifier,
  isNodeBuiltinSpecifier,
  loadBuiltin,
  listBuiltins,
  type BuiltinFactory,
  type BuiltinGroup,
} from './builtin-registry.ts';
// ADR-0621: the group an entry lists for a capability it leaves out.
export {
  childProcessAbsent,
  fetchAbsent,
  netAbsent,
  readlineAbsent,
  sqliteAbsent,
  vmAbsent,
  wasiAbsent,
  workerThreadsAbsent,
  zlibAbsent,
} from './absent-builtins.ts';
// ADR-0623: per builtin, the names Node 24.16 exports; each links, one rifty lacks as `undefined`.
export { nodeBuiltinExports } from './generated/node-builtin-exports.ts';
export {
  DEFAULT_PREVIEW_PREFIX,
  PREVIEW_PREFIX_RE,
  PREVIEW_LOCAL_HOST,
  normalizePreviewPrefix,
  previewPrefixPattern,
  buildPreviewPath,
  synthesizePreviewUrl,
  parsePreviewPath,
} from './preview-protocol.ts';
export { shellCommandExitCode, type ProcessExit, type ProcessExitSignal } from './process-exit.ts';
export {
  httpExchange,
  isLoopbackHost,
  registerHttpExchange,
  type HttpExchange,
  type HttpExchangeAnswer,
  type HttpExchangeRequest,
} from './loopback.ts';
export {
  HOST_BROADCAST_CHANNEL,
  channelNameFor,
  openHostBroadcastChannel,
} from './host-broadcast-channel.ts';
export {
  inheritPageHeapSizeLimit,
  inheritedPageHeapSizeLimit,
  pageHeapSizeLimitForWorker,
} from './host-heap-limit.ts';
export {
  HOST_FETCH,
  NODE_NETWORK_FETCH,
  bindHostFetch,
  createHostResponse,
  decompressHost,
  fetchHost,
  gzipHost,
  fetchNodeNetwork,
  nodeNetworkLoop,
  type NodeNetworkFetch,
} from './host-fetch.ts';
