import {
  type HttpExchangeRequest,
  type NodeNetworkFetch,
  NotImplementedError,
  isLoopbackUrl,
  primordials,
} from '@riftydev/io';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { commandHttpEnd } from '../../internal/command-http.ts';
import { ref, unref } from '../../internal/event-loop-keepalive.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { publicNodeProcess } from '../process-public.ts';
import { type FetchCaller, type FetchTransport, createTransport } from './dispatcher.ts';
import type { DispatcherBase } from './generated/algorithm.js';
import type { BodyState, FetchClasses, RequestState, UndiciBindings } from './generated/classes.js';
import { installFetchPlatformBindings } from './platform.ts';

/** The browser sends its own, or none: a server answers the same without the caller's. */
const browserOwnHeaders = new Set([
  'accept-charset',
  'accept-encoding',
  'connection',
  'content-length',
  'dnt',
  'host',
  'user-agent',
]);
/** The browser drops these too, and with them what the caller means. */
const forbiddenHeaders = new Set([
  'access-control-request-headers',
  'access-control-request-method',
  'cookie',
  'cookie2',
  'date',
  'expect',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);

/** Per process: a no-COI realm runs one after another. */
const warnedHeaders = new WeakMap<object, Set<string>>();

/**
 * What a browser request can carry of the caller's headers. SDKs always set `user-agent`: dropping
 * one of `browserOwnHeaders` warns once per name; any other the browser drops is a loud ceiling.
 */
function browserHeaders(entries: Iterable<readonly [string, string]>): [string, string][] {
  const sent: [string, string][] = [];
  const process = publicNodeProcess();
  const warned = warnedHeaders.get(process) ?? new Set();
  warnedHeaders.set(process, warned);
  for (const [originalName, value] of entries) {
    const name = originalName.toLowerCase();
    if (browserOwnHeaders.has(name)) {
      if (warned.has(name)) continue;
      warned.add(name);
      installFetchPlatformBindings().emitWarning(
        `fetch: the '${name}' header is not sent outside the sandbox: the browser sets its own`,
        { code: 'RIFTY_FETCH_HEADER' },
      );
      continue;
    }
    if (
      forbiddenHeaders.has(name) ||
      name.startsWith('proxy-') ||
      name.startsWith('sec-') ||
      (['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name) &&
        /\b(CONNECT|TRACE|TRACK)\b/iu.test(value))
    ) {
      throw new NotImplementedError('fetch.requestHeaders', name);
    }
    sent.push([originalName, value]);
  }
  return sent;
}

/**
 * The dispatcher's requests out of the sandbox: a redirect from a loopback server, npm `undici`.
 * What undici adds itself is no loss to tell of, nor a length the browser counts too.
 */
function outsideHeaders({ url, method, headers }: HttpExchangeRequest): [string, string][] {
  const own = new Map([
    ['host', [new URL(url).host]],
    ['connection', ['keep-alive', method === 'HEAD' ? 'close' : '']],
    ['sec-fetch-mode', ['cors']],
    ['user-agent', ['node', 'undici']],
    ['accept-encoding', ['gzip, deflate', 'br, gzip, deflate']],
  ]);
  return browserHeaders(
    headers.filter(
      ([name, value]) =>
        name !== 'content-length' &&
        name !== 'transfer-encoding' &&
        !own.get(name)?.includes(value),
    ),
  );
}

const fetchCaller = (): FetchCaller => {
  const owner = sameRealmCallbacks();
  return { owner, end: commandHttpEnd() ?? owner?.end };
};

/**
 * What takes undici's algorithm: a loopback `fetch`, npm `undici`. The first of them loads it: 10 KB
 * no boot pays, and a module that imports nothing — a bundler that keeps one file (the isolate's)
 * wraps in a call all that an `import()` reaches.
 */
function lazyTransport(bindings: UndiciBindings, classes: FetchClasses) {
  let transport: FetchTransport | undefined;
  return async <T>(
    caller: FetchCaller,
    run: (transport: FetchTransport) => T | Promise<T>,
  ): Promise<T> => {
    if (transport !== undefined) return run(transport);
    const release = holdHostIo(caller.owner);
    try {
      const { default: createFetchAlgorithm } = await import('./generated/algorithm.js');
      transport ??= createTransport(createFetchAlgorithm(...bindings), classes, outsideHeaders);
      if (!caller.end?.aborted) return await run(transport);
    } finally {
      release();
    }
    return new Promise(() => {}); // Its process ended meanwhile.
  };
}

/** Processes whose dispatcher is closed: no request of theirs goes out, outside neither. */
const closedDispatchers = new WeakSet<object>();

/** The realm's default dispatcher, where npm `undici` (7, 8) looks for one before it makes its own. */
function createRealmDispatcher(
  viaTransport: ReturnType<typeof lazyTransport>,
  realm: object,
): DispatcherBase {
  const end = (run: (own: DispatcherBase) => Promise<void> | undefined) => {
    const caller = fetchCaller();
    closedDispatchers.add(publicNodeProcess());
    return viaTransport(caller, (transport) => run(transport.dispatcher(caller)));
  };
  const dispatcher: DispatcherBase = {
    dispatch(options, handler) {
      const caller = fetchCaller();
      void viaTransport(caller, (transport) =>
        transport.dispatcher(caller).dispatch(options, handler),
      );
      return true;
    },
    close(callback) {
      const closed = end((own) => own.close(callback));
      return callback === undefined ? closed : undefined;
    },
    destroy(error, callback) {
      const destroyed = end((own) => own.destroy(error, callback));
      return callback === undefined && typeof error !== 'function' ? destroyed : undefined;
    },
  };
  for (const version of [1, 2])
    Object.defineProperty(realm, Symbol.for(`undici.globalDispatcher.${version}`), {
      value: dispatcher,
      writable: true,
    });
  return dispatcher;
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
export function createGuestFetch(
  classes: FetchClasses,
  bindings: UndiciBindings,
  nativeFetch: typeof fetch,
  realm: object,
): typeof fetch {
  const viaTransport = lazyTransport(bindings, classes);
  const dispatcher = createRealmDispatcher(viaTransport, realm);
  const dispatcherKey = Symbol.for('undici.globalDispatcher.1');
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
    const chosen =
      classes.getRequestDispatcher(requestObject) ??
      (realm as { [dispatcherKey]?: unknown })[dispatcherKey];
    if (chosen !== dispatcher) throw new NotImplementedError('fetch.dispatcher');
    const url = request.urlList[request.urlList.length - 1] as URL;
    if (isLoopbackUrl(url) || closedDispatchers.has(publicNodeProcess())) {
      const caller = fetchCaller();
      return viaTransport(caller, (transport) => transport.fetch(caller, requestObject));
    }
    if (request.body?.source === null) throw new NotImplementedError('fetch.streamingUpload');
    const headers = browserHeaders(request.headersList.entriesList);
    const referrer = transportReferrer(request);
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
        headers,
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
  assertGuestAlive();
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
        const end = lifetime ? undefined : commandHttpEnd();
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
        return commandHttpEnd();
      },
    },
  });
}
