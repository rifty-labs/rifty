import { browserGlobals } from './browser-globals.ts';
import { NotImplementedError } from './errors.ts';
import { realmRecord } from './realm-record.ts';

// Resource codecs must keep working between guest invocations, even when
// the last guest exited and its zlib callbacks can no longer run.
let host: ReturnType<typeof hostClasses> | undefined;
/** Node's readable stream module once the realm has Node's web streams: a guest body is one of its. */
let node: ReturnType<typeof nodeReadable> | undefined;

function hostClasses() {
  const { Blob, ReadableStream, Response, CompressionStream, DecompressionStream } = globalThis;
  return {
    Blob,
    ReadableStream,
    nativeRequestURL: Object.getOwnPropertyDescriptor(Request.prototype, 'url')!.get!,
    nativeLocked: Object.getOwnPropertyDescriptor(ReadableStream.prototype, 'locked')!.get!,
    Response,
    CompressionStream,
    DecompressionStream,
    stream: Blob.prototype.stream,
  };
}

function nodeReadable(
  readable: Record<string, unknown>,
  isDisturbed: (body: ReadableStream<Uint8Array>) => boolean,
) {
  const Reader = readable.ReadableStreamDefaultReader as typeof ReadableStreamDefaultReader;
  return {
    isReadableStream: readable.isReadableStream as (
      body: unknown,
    ) => body is ReadableStream<Uint8Array>,
    isDisturbed,
    Reader,
    read: Reader.prototype.read,
    cancel: Reader.prototype.cancel,
  };
}

/** The host's classes for rifty's own resource I/O, before the realm's web streams replace them. */
export function captureHostStreams(): void {
  host ??= hostClasses();
}

/** Node's web streams, once bound (`streams/web-streams.ts`): a body of theirs goes to the host unwrapped. */
export function captureNodeReadable(...args: Parameters<typeof nodeReadable>): void {
  node ??= nodeReadable(...args);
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
  if (!node?.isReadableStream(body)) {
    // The native getter brand-checks without locking. A prototype alone
    // passes instanceof but would send the literal "[object ReadableStream]".
    if ('getReader' in body) host.nativeLocked.call(body);
    return body;
  }
  if (node.isDisturbed(body)) throw new TypeError('Disturbed ReadableStream body');
  const { Reader, read, cancel } = node;
  const { ReadableStream } = host;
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
/** `net.Socket.ref()`/`unref()` for whoever holds the loop for the socket's request. */
export interface SocketRef {
  readonly refed: boolean;
  /** `change`: called after each `ref()` and `unref()`; one at a time, the last given. */
  follow(change: () => void): void;
}
export interface NodeNetworkFetch {
  /** `lifetime`: `'socket'` holds the loop itself; a request's socket says whether the request does. */
  (url: string, init: RequestInit, lifetime?: 'socket' | SocketRef): Promise<Response>;
  /** Tells the program which headers of its WebSocket upgrade stay behind. */
  readonly upgradeHeaders?: (url: string, headers: Readonly<Record<string, string>>) => void;
  readonly loop?: {
    /** `kind`: as `process.getActiveResourcesInfo()` names it. */
    ref(kind: string): void;
    unref(kind: string): void;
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

/**
 * The realm's `fetch` as `node:http`'s transport. Chromium streams no upload over HTTP/1.1: in a browser
 * a streamed body goes once it ended, with the length it has, and no request takes the cookies of the page's
 * user along or leaves one: `fetch` does both on the page's own origin unless told.
 */
export function uploadingFetch(native: typeof fetch): typeof fetch {
  // Read once, before a program can define one.
  if (browserGlobals().location === undefined) return native;
  return async (url, { duplex, ...asked }: RequestInit & { duplex?: string } = {}) => {
    const init: RequestInit = { ...asked, credentials: 'omit' };
    const { body, headers, method = 'GET', signal } = init;
    const whole = duplex && body ? await wholeBody(body, signal) : undefined;
    const header = (name: string): string | undefined =>
      Array.isArray(headers)
        ? headers.find(([key]) => key?.toLowerCase() === name)?.[1]
        : undefined;
    const told = header('transfer-encoding') ? undefined : header('content-length');
    const written = whole?.byteLength ?? 0;
    const upload = whole || (!body && ['POST', 'PUT', 'PATCH'].includes(method));
    if (upload && told !== undefined && Number(told) !== written)
      throw new NotImplementedError(
        'http.request.content-length',
        `fetch sends the body's own length: ${written} bytes were written, the header says ${told}`,
      );
    return native(url, whole ? { ...init, body: whole } : init);
  };
}

/** An abort does not wait for the rest of it. */
export async function wholeBody(body: BodyInit, signal?: AbortSignal | null): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    createHostResponse(body).arrayBuffer().then(resolve, reject);
  });
}

/** Native-compatible node:http transport; guest Fetch admission does not narrow it. */
export function fetchNodeNetwork(
  url: string,
  init: RequestInit,
  lifetime?: 'socket' | SocketRef,
): Promise<Response> {
  const transport = nodeNetwork();
  return transport === undefined
    ? uploadingFetch(globalThis.fetch)(url, init)
    : transport(url, init, lifetime);
}

/** The realm's own; its `loop`: a socket can hold the guest loop between requests, or unref even during fetch. */
export function nodeNetwork(): NodeNetworkFetch | undefined {
  return (realmRecord as { [NODE_NETWORK_FETCH]?: NodeNetworkFetch })[NODE_NETWORK_FETCH];
}
