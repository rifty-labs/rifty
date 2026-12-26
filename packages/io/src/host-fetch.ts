import { realmRecord } from './realm-record.ts';

// Resource codecs must keep working between guest invocations, even when
// the last guest exited and its zlib callbacks can no longer run.
let host: ReturnType<typeof hostBindings> | undefined;

function hostBindings(
  readable: Record<string, unknown>,
  isDisturbed: (body: ReadableStream<Uint8Array>) => boolean,
) {
  const { Blob, ReadableStream, Response, CompressionStream, DecompressionStream } = globalThis;
  const Reader = readable.ReadableStreamDefaultReader as typeof ReadableStreamDefaultReader;
  return {
    Blob,
    ReadableStream,
    nativeRequestURL: Object.getOwnPropertyDescriptor(Request.prototype, 'url')!.get!,
    nativeLocked: Object.getOwnPropertyDescriptor(ReadableStream.prototype, 'locked')!.get!,
    isReadableStream: readable.isReadableStream as (
      body: unknown,
    ) => body is ReadableStream<Uint8Array>,
    isDisturbed,
    Reader,
    read: Reader.prototype.read,
    cancel: Reader.prototype.cancel,
    Response,
    CompressionStream,
    DecompressionStream,
    stream: Blob.prototype.stream,
  };
}

export function captureHostStreams(...args: Parameters<typeof hostBindings>) {
  host ??= hostBindings(...args);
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

// Blink's BodyInit falls back to string conversion for a Node stream.
// Pull only on native demand, leaving the producer's backpressure intact.
function hostBody(body: BodyInit): BodyInit {
  if (!host || typeof body !== 'object' || body === null) return body;
  if (!host.isReadableStream(body)) {
    // The native getter brand-checks without locking. A prototype alone
    // passes instanceof but would send the literal "[object ReadableStream]".
    if ('getReader' in body) host.nativeLocked.call(body);
    return body;
  }
  if (host.isDisturbed(body)) throw new TypeError('Disturbed ReadableStream body');
  const { Reader, read, cancel, ReadableStream } = host;
  const reader = new Reader(body);
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const chunk = await read.call(reader);
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      },
      cancel: (reason) => cancel.call(reader, reason),
    },
    { highWaterMark: 0 },
  );
}

export function createHostResponse(body: BodyInit, init?: ResponseInit) {
  const { Response } = host ?? globalThis;
  return new Response(hostBody(body), init);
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

// The saved fetch is also the transport for node:http and Node Fetch.
export function bindHostFetch(native: typeof fetch): typeof fetch {
  return async (...args) => {
    // Blink treats a foreign Request as a URL and sends GET /[object%20Request].
    // Brand-check before egress without touching the request's body.
    const [input, init] = args;
    if (host && typeof input === 'object' && input !== null && 'body' in input)
      host.nativeRequestURL.call(input);
    const body = init?.body;
    if (body != null) {
      const converted = hostBody(body);
      if (converted !== body) args[1] = { ...init, body: converted };
    }
    return native(...args);
  };
}

export function fetchHost(...args: Parameters<typeof fetch>): Promise<Response> {
  const native = (realmRecord as { [HOST_FETCH]?: typeof fetch })[HOST_FETCH] ?? globalThis.fetch;
  return Reflect.apply(native, globalThis, args) as Promise<Response>;
}

/** Native-compatible node:http transport; guest Fetch admission does not narrow it. */
export function fetchNodeNetwork(
  url: string,
  init: RequestInit,
  lifetime?: 'socket',
): Promise<Response> {
  const transport = (realmRecord as { [NODE_NETWORK_FETCH]?: NodeNetworkFetch })[
    NODE_NETWORK_FETCH
  ];
  return transport === undefined ? globalThis.fetch(url, init) : transport(url, init, lifetime);
}

/** A socket can hold the guest loop between requests, or unref even during fetch. */
export function nodeNetworkLoop() {
  return (realmRecord as { [NODE_NETWORK_FETCH]?: NodeNetworkFetch })[NODE_NETWORK_FETCH]?.loop;
}
