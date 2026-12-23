/**
 * `@riftydev/io/internal/primitives`: io for code that runs before a program (ADR-0620): the no-COI
 * owner's start graph (`NotImplementedError`, the host's fetch, guest cpus, heap limit) and the chunks
 * it fetches before one (install, snapshot: `shellCommandExitCode`, the host broadcast channel).
 * `buffer-limits.ts` too: its load-time probe of the engine's longest string makes errors under its
 * module's top-level frame, which stay in this small file (ADR-0620 §K1 hazard). Bundlers place code
 * by file: a re-export here is in the start set. The root re-exports this module and adds what only
 * runs a program (`EventEmitter`, `Buffer`, primordials, streams, …).
 */

export { NotImplementedError } from './errors.ts';
export { bufferConstants, kMaxLength, kStringMaxLength } from './buffer-limits.ts';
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
