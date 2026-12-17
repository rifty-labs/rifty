// Resource codecs must keep working between guest invocations, even when
// the last guest exited and its zlib callbacks can no longer run.
type HostStreams = Pick<
  typeof globalThis,
  'Blob' | 'Response' | 'CompressionStream' | 'DecompressionStream'
>;
let host: (HostStreams & { stream: typeof Blob.prototype.stream }) | undefined;

export function captureHostStreams(): void {
  if (host) return;
  const { Blob, Response, CompressionStream, DecompressionStream } = globalThis;
  host = {
    Blob,
    Response,
    CompressionStream,
    DecompressionStream,
    stream: Blob.prototype.stream,
  };
}

function hostBytes(bytes: Uint8Array) {
  const { Blob } = host ?? globalThis;
  const stream = host?.stream ?? Blob.prototype.stream;
  return stream.call(new Blob([bytes as BlobPart]));
}

export function decompressHost(bytes: Uint8Array, format: 'gzip' | 'deflate') {
  const { DecompressionStream } = host ?? globalThis;
  if (typeof DecompressionStream !== 'function')
    throw new Error(`No ${format} support in this environment (need DecompressionStream)`);
  return hostBytes(bytes).pipeThrough(new DecompressionStream(format));
}

export function gzipHost(bytes: Uint8Array) {
  const { CompressionStream } = host ?? globalThis;
  return hostBytes(bytes).pipeThrough(new CompressionStream('gzip'));
}

export function createHostResponse(body: BodyInit, init?: ResponseInit) {
  const { Response } = host ?? globalThis;
  return new Response(body, init);
}

/** Browser resource I/O, independent of the guest's Node Fetch globals. */
export const HOST_FETCH: unique symbol = Symbol.for('rifty.host.fetch');
export const NODE_NETWORK_FETCH: unique symbol = Symbol.for('rifty.node.networkFetch');
export interface NodeNetworkFetch {
  (url: string, init: RequestInit, lifetime?: 'socket'): Promise<Response>;
  readonly loop?: {
    ref(): void;
    unref(): void;
    /** Capture at socket creation in a reused command realm. */
    readonly processEnd?: AbortSignal;
  };
}

export function fetchHost(...args: Parameters<typeof fetch>): Promise<Response> {
  const native = (globalThis as { [HOST_FETCH]?: typeof fetch })[HOST_FETCH] ?? globalThis.fetch;
  return Reflect.apply(native, globalThis, args) as Promise<Response>;
}

/** Native-compatible node:http transport; guest Fetch admission does not narrow it. */
export function fetchNodeNetwork(
  url: string,
  init: RequestInit,
  lifetime?: 'socket',
): Promise<Response> {
  const transport = (globalThis as { [NODE_NETWORK_FETCH]?: NodeNetworkFetch })[NODE_NETWORK_FETCH];
  return transport === undefined ? globalThis.fetch(url, init) : transport(url, init, lifetime);
}

/** A socket can hold the guest loop between requests, or unref even during fetch. */
export function nodeNetworkLoop() {
  return (globalThis as { [NODE_NETWORK_FETCH]?: NodeNetworkFetch })[NODE_NETWORK_FETCH]?.loop;
}
