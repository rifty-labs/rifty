/**
 * `@riftydev/io/internal/primitives`: io's root less what only runs a program: Node's stream stack
 * (`streams/host.ts`, whose load builds the root stream core), Node's builtin export names and the
 * absence groups. The no-COI owner's start graph imports this, so those come with what runs a
 * program (ADR-0620); bundlers place code by file, so one root import there, or a re-export here,
 * would put them back before ready. The root re-exports this module and adds them.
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
  unpooledWrap,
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
export {
  DEFAULT_PREVIEW_PREFIX,
  PREVIEW_PREFIX_RE,
  PREVIEW_LOCAL_HOST,
  PREVIEW_TRANSPORT_ERROR_HEADER,
  isPreviewUpstreamResponse,
  normalizePreviewPrefix,
  previewPrefixPattern,
  buildPreviewPath,
  synthesizePreviewUrl,
  parsePreviewPath,
  type PreviewTransportErrorSource,
} from './preview-protocol.ts';
export { shellCommandExitCode, type ProcessExit, type ProcessExitSignal } from './process-exit.ts';
export { SIGNALS, type SignalName, isSignalName, signalName, signalNames } from './signals.ts';
export {
  HOST_BROADCAST_CHANNEL,
  channelNameFor,
  openHostBroadcastChannel,
} from './host-broadcast-channel.ts';
export {
  DEFAULT_GUEST_MAX_CPUS,
  guestMaxCpus,
  inheritGuestMaxCpus,
  inheritedGuestMaxCpus,
  validateGuestMaxCpus,
} from './guest-max-cpus.ts';
export {
  type PageMemory,
  inheritPageMemory,
  inheritedPageMemory,
  pageMemoryForWorker,
} from './page-memory.ts';
export { type TabMemory, readTabMemory } from './tab-memory.ts';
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
