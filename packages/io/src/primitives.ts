/**
 * `@riftydev/io/internal/primitives`: io for code that runs before a program (ADR-0620): the no-COI
 * owner's start graph (`NotImplementedError`, the host's fetch, guest cpus, page memory) and the chunks
 * it fetches before one (install, snapshot: `shellCommandExitCode`, the host broadcast channel) or for a
 * preview page alone (the preview protocol, ADR-0690).
 * `buffer-limits.ts` too: its load-time probe of the engine's longest string has the engine throw
 * `RangeError`s two frames under its module's top level. Free without an inspector; under one
 * (Playwright) the first error's stack re-parses the file that frame sits in, once per realm: kept
 * small here (ADR-0620 2026-12-23 correction). Bundlers place code by file: a re-export here is in the
 * start set. The root re-exports this module and adds what only runs a program (`EventEmitter`,
 * `Buffer`, primordials, streams, …).
 */

export { boundToGlobal, browserGlobals, hideBrowserGlobals, isWorker } from './browser-globals.ts';
export { existingRealmRecord, realmRecord } from './realm-record.ts';
export { NotImplementedError } from './errors.ts';
export {
  DEFAULT_PREVIEW_PREFIX,
  PREVIEW_PREFIX_RE,
  PREVIEW_LOCAL_HOST,
  PREVIEW_TRANSPORT_ERROR_HEADER,
  PREVIEW_ADDRESS_TIMING,
  PREVIEW_OPENER_ASK,
  PREVIEW_CHILD_CLAIM,
  PREVIEW_DOWNLOAD_MARK,
  PREVIEW_LOCALHOST_MARK,
  PREVIEW_PAGE_LEFT,
  PREVIEW_PAGE_LISTENS,
  PREVIEW_RETURN_ASK,
  isPreviewUpstreamResponse,
  normalizePreviewPrefix,
  previewPrefixPattern,
  buildPreviewPath,
  synthesizePreviewUrl,
  parsePreviewPath,
  type PreviewOpenerQuestion,
  type PreviewTransportErrorSource,
} from './preview-protocol.ts';
export { loopbackHost } from './loopback-host.ts';
export { cpuWaits } from './util/cpu-time.ts';
export { bufferConstants, kMaxLength, kStringMaxLength } from './buffer-limits.ts';
export {
  processName,
  shellCommandExitCode,
  type ProcessExit,
  type ProcessExitSignal,
} from './process-exit.ts';
export type { StdinState } from './stdin-state.ts';
export { SIGNALS, type SignalName, isSignalName, signalName, signalNames } from './signals.ts';
export {
  HOST_BROADCAST_CHANNEL,
  channelNameFor,
  isOwnTarget,
  openHostBroadcastChannel,
  ownTarget,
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
export {
  type PortTable,
  type PortUse,
  bindReadsBytes,
  createPortTable,
  endRun,
  hasPortTable,
  inheritPortTable,
  leavePort,
  ownsPort,
  portBind,
  portOwner,
  portTableForWorker,
  takePort,
} from './port-table.ts';
export {
  answeredAddress,
  corsProxyAddress,
  corsProxyHint,
  corsProxyOption,
  installCorsProxy,
  throughCorsProxy,
  type CorsProxy,
} from './cors-proxy.ts';
export {
  HOST_FETCH,
  NODE_NETWORK_FETCH,
  bindHostFetch,
  createHostResponse,
  decompressHost,
  fetchHost,
  gzipHost,
  fetchNodeNetwork,
  nodeNetwork,
  type NodeNetworkFetch,
  uploadingFetch,
  wholeBody,
} from './host-fetch.ts';
