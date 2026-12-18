import { type NodeNetworkFetch, NotImplementedError, primordials } from '@riftydev/io';
import { ref, unref } from '../../internal/event-loop-keepalive.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import type { BodyState, FetchClasses, RequestState } from './generated/classes.js';
import { installFetchPlatformBindings } from './platform.ts';

const forbiddenHeaders = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via',
]);

/** Browser restrictions are an explicit transport ceiling, never header loss. */
function checkTransport(request: RequestState, dispatcher: unknown): void {
  const body = request.body;
  if (body !== null && body.source === null) throw new NotImplementedError('fetch.streamingUpload');
  if (dispatcher !== undefined) throw new NotImplementedError('fetch.dispatcher');
  for (const [originalName, value] of request.headersList.entriesList) {
    const name = originalName.toLowerCase();
    if (
      forbiddenHeaders.has(name) ||
      name.startsWith('proxy-') ||
      name.startsWith('sec-') ||
      (['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name) &&
        /\b(CONNECT|TRACE|TRACK)\b/iu.test(value))
    ) {
      throw new NotImplementedError('fetch.requestHeaders', name);
    }
  }
}

/** Chromium accepts caller referrers only from its own origin. */
function transportReferrer(request: RequestState): string | undefined {
  const referrer = request.referrer;
  if (referrer === 'no-referrer' || request.referrerPolicy === 'no-referrer') return '';
  if (referrer === 'client') return undefined;
  if (typeof location !== 'undefined' && referrer.origin !== location.origin)
    throw new NotImplementedError('fetch.referrer');
  return referrer.href;
}

/** Caller cancellation settles even when a guest-supplied Blob stream stalls. */
function uploadBytes(
  body: BodyState,
  signal: AbortSignal,
  classes: FetchClasses,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    classes.fullyReadBody(
      body,
      (bytes) => {
        signal.removeEventListener('abort', abort);
        resolve(bytes);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

type HoldRead = () => (() => void) | undefined;

function networkBody(
  source: ReadableStream<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
  release: () => void,
  processEnd?: AbortSignal,
  holdRead?: HoldRead,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let abort: () => void;
  const stream = new ReadableStream(
    {
      type: 'bytes',
      start(controller) {
        const weakController = new WeakRef(controller);
        const weakReader = new WeakRef(reader);
        abort = () => {
          // Undici substitutes AbortError for falsy reasons only on the response body.
          weakController
            .deref()
            ?.error(signal.reason || new DOMException('The operation was aborted.', 'AbortError'));
          void weakReader
            .deref()
            ?.cancel(signal.reason)
            .catch(() => {})
            .finally(release);
          release();
        };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      },
      async pull(controller) {
        // A full queue stops pulling. Only outstanding host reads keep a child alive.
        const finish = holdRead?.();
        try {
          const { done, value } = await reader.read();
          if (processEnd?.aborted) return;
          if (done) {
            controller.close();
            controller.byobRequest?.respond(0);
            release();
          } else controller.enqueue(value);
        } catch (error) {
          if (processEnd?.aborted) return;
          // A failed body has no buffered bytes left to abort. Drop the listener's Request.
          signal.removeEventListener('abort', abort);
          controller.error(error);
          release();
        } finally {
          finish?.();
        }
      },
      async cancel(reason) {
        signal.removeEventListener('abort', abort);
        try {
          await reader.cancel(reason);
        } finally {
          release();
        }
      },
    },
    { highWaterMark: 65536 },
  );
  return stream;
}

/** One network body, owned by the JS Response; consumers never get a second view. */
export function createGuestFetch(classes: FetchClasses, nativeFetch: typeof fetch): typeof fetch {
  const dispatcherKey = Symbol.for('undici.globalDispatcher.1');
  const realm = globalThis as typeof globalThis & { [dispatcherKey]?: unknown };
  const hostDispatcher = realm[dispatcherKey];
  const guestFetch = async function fetch(
    input: RequestInfo | URL,
    init: RequestInit | undefined = undefined,
  ): Promise<Response> {
    // biome-ignore lint/style/noArguments: preserve fetch.length=1 and omitted-vs-undefined argument checking.
    classes.argumentLengthCheck(arguments, 1, 'globalThis.fetch');
    const requestObject = new classes.Request(input, init);
    const request = classes.getRequestState(requestObject);
    const signal = requestObject.signal;
    if (signal.aborted) {
      const cancel =
        request.body === null
          ? undefined
          : installFetchPlatformBindings().prepareBodyAbort(request.body.stream);
      // Node rejects first; a synchronous user cancel throw remains a separate failure.
      const rejected = Promise.reject<Response>(signal.reason);
      cancel?.(signal.reason);
      return rejected;
    }
    checkTransport(
      request,
      classes.getRequestDispatcher(requestObject) ??
        (realm[dispatcherKey] !== hostDispatcher ? realm[dispatcherKey] : undefined),
    );
    const referrer = transportReferrer(request);
    const url = request.urlList[request.urlList.length - 1] as URL;
    return holdNetwork(async (release, holdRead, end) => {
      signal.throwIfAborted();
      // HTTP/1 upload streams are not supported by native Chromium fetch.
      // Consume the real JS multipart/body bytes; native never re-encodes them.
      const body =
        request.body === null ? undefined : await uploadBytes(request.body, signal, classes);
      if (request.keepalive && body !== undefined && body.byteLength > 65536) {
        throw new NotImplementedError('fetch.keepalive');
      }
      const response = await nativeFetch(url.href, {
        method: request.method,
        headers: request.headersList.entriesList,
        body,
        signal,
        redirect: request.redirect,
        // Node 24 has no HTTP cache, including force-cache/only-if-cached.
        cache: 'no-store',
        credentials: 'omit',
        integrity: request.integrity,
        keepalive: request.keepalive,
        mode: 'cors',
        referrer,
        referrerPolicy: request.referrerPolicy,
      });
      return responseFromHost(response, url, signal, classes, release, 'basic', end, holdRead);
    }, requestObject);
  };
  Object.defineProperty(guestFetch, 'name', { value: 'fetch', configurable: true });
  return guestFetch;
}

// Only the Request owns Undici's controller strongly. Even the upload producer can
// disappear during a stalled read, leaving no other root for the abort listener.
const activeRequests = new (primordials.SafeSet as SetConstructor)<Request>();

/** The same lifetime owner serves Fetch and the existing native HTTP egress. */
function holdNetwork(
  run: (release: () => void, holdRead?: HoldRead, end?: AbortSignal) => Promise<Response>,
  request?: Request,
  lifetime?: 'socket',
): Promise<Response> {
  let child = lifetime ? undefined : sameRealmCallbacks();
  const root = !lifetime && !child;
  const end = child?.end;
  if (root) ref();
  if (request) activeRequests.add(request);
  // The child can retire while a host operation is still pending.
  const holdRead = child && (() => child && holdHostIo(child));
  const headers = holdRead?.();
  let released = false;
  const release = (): void => {
    if (!released) {
      released = true;
      if (request) activeRequests.delete(request);
      end?.removeEventListener('abort', release);
      headers?.();
      child = undefined;
      if (root) unref();
    }
  };
  end?.addEventListener('abort', release, { once: true });
  if (end?.aborted) release();
  return run(release, holdRead, end).then(
    (response) => {
      headers?.();
      return response;
    },
    (error) => {
      release();
      throw error;
    },
  );
}

function responseFromHost(
  response: Response,
  url: URL,
  signal: AbortSignal,
  classes: FetchClasses,
  release: () => void,
  type: 'basic' | 'cors' = 'basic',
  processEnd?: AbortSignal,
  holdRead?: HoldRead,
): Response {
  if (response.type === 'opaque' || response.type === 'opaqueredirect')
    throw new NotImplementedError('fetch.opaqueResponse');
  const stream =
    response.body === null
      ? null
      : networkBody(response.body, signal, release, processEnd, holdRead);
  if (stream === null) release();
  return classes.fromInnerResponse(
    classes.makeResponse({
      type,
      status: response.status,
      statusText: response.statusText,
      urlList: response.redirected ? [url, new URL(response.url)] : [new URL(response.url)],
      headersList: classes.getHeadersList(new classes.Headers(response.headers)),
      body: stream === null ? null : { stream, source: null, length: null },
    }),
    'immutable',
  );
}

// A reused realm must end outstanding node:http requests with their process.
// The host transport is aborted without delivering a later error to a dead guest.
let processEnd: AbortSignal | undefined;
export function openCommandHttp(): () => void {
  const controller = new AbortController();
  processEnd = controller.signal;
  return () => {
    processEnd = undefined;
    controller.abort();
  };
}

/**
 * Preserve ADR-0181's native streaming HTTP transport, sharing only the body/ref
 * owner. Keeps the host's `'cors'` type: `node:http` reads it to know CORS may
 * have hidden headers (`content-encoding`).
 */
export function createNodeNetworkFetch(
  classes: FetchClasses,
  nativeFetch: typeof fetch,
): NodeNetworkFetch {
  const transport: NodeNetworkFetch = (url, init, lifetime) =>
    holdNetwork(
      async (release, holdRead, childEnd) => {
        // RegistrySocket owns both the loop ref and the exchange abort controller.
        const end = lifetime ? undefined : processEnd;
        const receive = (response: Response, finish: () => void) =>
          responseFromHost(
            response,
            new URL(url),
            init.signal ?? new AbortController().signal,
            classes,
            finish,
            response.type === 'cors' ? 'cors' : 'basic',
            end ?? childEnd,
            holdRead,
          );
        if (!end) return receive(await nativeFetch(url, init), release);
        const controller = new AbortController();
        const abort = () => controller.abort(init.signal?.reason);
        const close = () => {
          done();
          controller.abort();
        };
        const done = () => {
          end.removeEventListener('abort', close);
          init.signal?.removeEventListener('abort', abort);
          release();
        };
        const response = await new Promise<Response>((resolve, reject) => {
          end.addEventListener('abort', close, { once: true });
          init.signal?.addEventListener('abort', abort, { once: true });
          if (init.signal?.aborted) abort();
          nativeFetch(url, { ...init, signal: controller.signal }).then(
            (value) => {
              if (!end.aborted) resolve(value);
            },
            (error) => {
              if (!end.aborted) {
                done();
                reject(error);
              }
            },
          );
        });
        return receive(response, done);
      },
      undefined,
      lifetime,
    );
  return Object.assign(transport, {
    loop: {
      ref,
      unref,
      get processEnd() {
        return processEnd;
      },
    },
  });
}
