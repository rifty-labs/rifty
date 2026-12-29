import {
  type HttpExchange,
  type HttpExchangeOver,
  type HttpExchangeRequest,
  type NodeNetworkFetch,
  NotImplementedError,
  type SocketRef,
  answeredAddress,
  browserGlobals,
  corsProxyAddress,
  corsProxyHint,
  exchangeOver,
  isLoopbackUrl,
  primordials,
  uploadingFetch,
} from '@riftydev/io';
import { cpuResumes } from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { commandHttpEnd } from '../../internal/command-http.ts';
import { DOMException } from '../../internal/dom-exception.ts';
import { ref, unref } from '../../internal/event-loop-keepalive.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { type FetchCaller, type FetchTransport, createTransport } from './dispatcher.ts';
import type { Dispatcher, FetchAlgorithm } from './generated/algorithm.js';
import type { BodyState, FetchClasses, RequestState, UndiciBindings } from './generated/classes.js';
import { outsideHeaders, upgradeHeaders, warnOnce } from './outside-headers.ts';
import { installFetchPlatformBindings } from './platform.ts';

// A program may replace the global ones (vitest's jsdom does).
const { Headers, TypeError: HostTypeError } = globalThis;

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
/** What a proxy passes on of a page's request (the user's choice, 2026-12-29): sent without them, and told. */
const pageHeaders = new Set(['cookie', 'origin', 'referer', 'sec-fetch-site']);
/** The browser drops these too, and with them what the caller means. */
const forbiddenHeaders = new Set([
  'access-control-request-headers',
  'access-control-request-method',
  'cookie2',
  'date',
  'expect',
  'keep-alive',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
]);

/**
 * What a browser request can carry of the caller's headers. SDKs always set `user-agent`: dropping
 * one of `browserOwnHeaders` warns once per name, `pageHeaders` once per site; other `sec-*` are the
 * browser's own (ADR-0704 §3); any other it drops is a loud ceiling.
 */
function browserHeaders(
  { origin }: URL,
  entries: Iterable<readonly [string, string]>,
): [string, string][] {
  const sent: [string, string][] = [];
  const lost: string[] = [];
  for (const [originalName, value] of entries) {
    const name = originalName.toLowerCase();
    if (browserOwnHeaders.has(name)) {
      warnOnce(
        `fetch ${name}`,
        `fetch: the '${name}' header is not sent outside the sandbox: the browser sets its own`,
      );
      continue;
    }
    if (pageHeaders.has(name)) {
      if (value) lost.push(name);
      continue;
    }
    if (name.startsWith('sec-')) continue;
    if (
      forbiddenHeaders.has(name) ||
      name.startsWith('proxy-') ||
      (['x-http-method', 'x-http-method-override', 'x-method-override'].includes(name) &&
        /\b(CONNECT|TRACE|TRACK)\b/iu.test(value))
    ) {
      throw new NotImplementedError('fetch.requestHeaders', name);
    }
    sent.push([originalName, value]);
  }
  if (lost.length > 0)
    warnOnce(
      `fetch headers ${origin}`,
      `fetch: the '${lost.sort().join(', ')}' ${lost.length > 1 ? 'headers are' : 'header is'} not sent to ${origin}: a browser sends no 'cookie' of the program's (a login kept in it does not reach the server) and its own 'origin', 'referer' and 'sec-fetch-site'`,
    );
  return sent;
}

/**
 * A redirect from a loopback server out of the sandbox.
 * What undici adds itself is no loss to tell of, nor a length the browser counts too.
 */
function redirectHeaders({ url, method, headers }: HttpExchangeRequest): [string, string][] {
  const own = new Map([
    ['host', [new URL(url).host]],
    ['connection', ['keep-alive', method === 'HEAD' ? 'close' : '']],
    ['user-agent', ['node']],
    ['accept-encoding', ['gzip, deflate', 'br, gzip, deflate']],
  ]);
  return browserHeaders(
    new URL(url),
    headers.filter(
      ([name, value]) =>
        name !== 'content-length' &&
        name !== 'transfer-encoding' &&
        !own.get(name)?.includes(value),
    ),
  );
}

/** Its warnings are the caller's, as a direct request's. */
async function redirectedOutside(
  browser: boolean,
  exchange: HttpExchange,
  request: HttpExchangeRequest,
  { owner, end }: FetchCaller,
) {
  const asCaller = <T>(run: () => T): T => (owner ? owner.run(run) : run());
  const headers = asCaller(() => redirectHeaders(request));
  try {
    return await exchange({ ...request, headers });
  } catch (error) {
    if (!browser || request.signal.aborted || !(error instanceof HostTypeError)) throw error;
    throw noAnswer(new URL(request.url), undefined, (warn) => {
      if (!end?.aborted) asCaller(warn);
    });
  }
}

export const fetchCaller = (): FetchCaller => {
  const owner = sameRealmCallbacks();
  return { owner, end: commandHttpEnd() ?? owner?.end };
};

const DISPATCHER = Symbol.for('undici.globalDispatcher.1');
const realm = globalThis as typeof globalThis & { [DISPATCHER]?: Dispatcher };
const hostDispatcher = realm[DISPATCHER];
/** The one the program gave undici for all its requests, if it did. */
export const programDispatcher = (): Dispatcher | undefined =>
  realm[DISPATCHER] === hostDispatcher ? undefined : realm[DISPATCHER];

/**
 * The first loopback `fetch` loads undici's algorithm: 10 KB
 * no boot pays, and a module that imports nothing — a bundler that keeps one file (the isolate's)
 * wraps in a call all that an `import()` reaches.
 */
function lazyTransport(bindings: UndiciBindings, classes: FetchClasses, browser: boolean) {
  let algorithm: FetchAlgorithm | undefined;
  let transport: FetchTransport | undefined;
  /** `given`: the program's own dispatcher connects by itself, whoever it asks. */
  return async (
    request: Request,
    given?: Dispatcher,
    over?: HttpExchangeOver,
  ): Promise<Response> => {
    const caller = { ...fetchCaller(), over };
    let release = algorithm === undefined ? holdHostIo(caller.owner, 'TCPSocketWrap') : undefined;
    try {
      algorithm ??= (await import('./generated/algorithm.js')).default(...bindings);
      transport ??= createTransport(algorithm, classes, (...redirected) =>
        redirectedOutside(browser, ...redirected),
      );
      if (release) {
        const named = release;
        release = holdHostIo(caller.owner); // the exchange has its own name
        named();
      }
      if (!caller.end?.aborted)
        return await (given ? algorithm.dispatchFetch(request, given) : transport(caller, request));
    } finally {
      over?.drop();
      release?.();
    }
    return new Promise(() => {}); // Its process ended meanwhile.
  };
}

/** Chromium accepts caller referrers only from its own origin. */
function transportReferrer(request: RequestState): string | undefined {
  const referrer = request.referrer;
  if (referrer === 'no-referrer' || request.referrerPolicy === 'no-referrer') return '';
  if (referrer === 'client') return undefined;
  const { location } = browserGlobals();
  if (location !== undefined && referrer.origin !== location.origin)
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
          cpuResumes();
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

/** The browser's `fetch` takes its own class alone; a Request's is of the global `AbortController`, a DOM library's too. */
function browserSignal(signal: AbortSignal): AbortSignal {
  const own = new AbortController();
  if (Object.getPrototypeOf(own.signal) === Object.getPrototypeOf(signal)) return signal;
  const abort = () => own.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  return own.signal;
}

/** Node's words for a URL that names no site. */
const NO_SITE: Readonly<Record<string, string>> = {
  'about:': 'about scheme is not supported',
  'blob:': 'invalid method',
  'data:': 'failed to fetch the data URL',
  'file:': 'not implemented... yet...',
};

/** The `cause` of Node's error. A browser names no reason, so it has no code; a program may print neither. */
function noAnswer(
  url: URL,
  asked: { redirect: string; integrity: string } | undefined,
  owner: (run: () => void) => void,
  proxied?: string,
): Error {
  if (!/^https?:$/.test(url.protocol)) return new Error(NO_SITE[url.protocol] ?? 'unknown scheme');
  const mixed =
    url.protocol === 'http:' && browserGlobals().location?.origin.startsWith('https:')
      ? ', or is http: under an https: page'
      : '';
  const own =
    asked && (asked.redirect === 'error' || asked.integrity)
      ? ", or its answer is not what the request's `redirect` or `integrity` lets through"
      : '';
  const hint = corsProxyHint(url);
  const why = proxied
    ? `no answer for ${url.origin} came through the host's proxy (\`corsProxy\`)${own}; the browser does not say why`
    : `no answer from ${url.origin} can be read here: usually it, or where it redirects, does not allow this request from other sites (CORS), or cannot be reached${mixed}${own}; the browser does not say which${hint && `; ${hint}`}`;
  owner(() => warnOnce(`no answer ${url.origin}`, `fetch: ${why}`, 'RIFTY_FETCH_FAILED'));
  return new Error(why);
}

/** One network body, owned by the JS Response; consumers never get a second view. */
export function createGuestFetch(
  classes: FetchClasses,
  bindings: UndiciBindings,
  nativeFetch: typeof fetch,
): typeof fetch {
  // Read once, before a program can define one.
  const browser = browserGlobals().location !== undefined;
  const loopbackFetch = lazyTransport(bindings, classes, browser);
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
    const url = request.urlList[request.urlList.length - 1] as URL;
    // `data:`, `blob:` and the schemes nobody has take no connection, so no dispatcher.
    const connects = url.protocol === 'http:' || url.protocol === 'https:';
    const chosen = connects
      ? (classes.getRequestDispatcher(requestObject) ?? programDispatcher())
      : undefined;
    if (chosen !== undefined) return loopbackFetch(requestObject, chosen as Dispatcher);
    const over = exchangeOver?.(url);
    if ((over && (await over.taken)) || isLoopbackUrl(url))
      return loopbackFetch(requestObject, undefined, over);
    if (request.body?.source === null) throw new NotImplementedError('fetch.streamingUpload');
    const headers = browserHeaders(url, request.headersList.entriesList);
    // The origin of a `blob:` URL is its page's.
    const proxied = connects ? corsProxyAddress(url, request.method, headers) : undefined;
    const referrer = proxied ? '' : transportReferrer(request);
    return holdNetwork(async (release, holdRead, end, owner) => {
      signal.throwIfAborted();
      // HTTP/1 upload streams are not supported by native Chromium fetch.
      // Consume the real JS multipart/body bytes; native never re-encodes them.
      const body =
        request.body === null ? undefined : await uploadBytes(request.body, signal, classes);
      if (request.keepalive && body !== undefined && body.byteLength > 65536) {
        throw new NotImplementedError('fetch.keepalive');
      }
      const response = await nativeFetch(proxied ?? url.href, {
        method: request.method,
        headers,
        body,
        signal: browserSignal(signal),
        redirect: request.redirect,
        // Node 24 has no HTTP cache, including force-cache/only-if-cached.
        cache: 'no-store',
        credentials: 'omit',
        integrity: request.integrity,
        keepalive: request.keepalive,
        mode: 'cors',
        referrer,
        referrerPolicy: request.referrerPolicy,
      }).catch((error: unknown) => {
        // An abort rejects with the caller's reason, whatever it is.
        const refused = browser && !signal.aborted && error instanceof HostTypeError;
        throw refused
          ? new HostTypeError('fetch failed', { cause: noAnswer(url, request, owner, proxied) })
          : error;
      });
      if (!connects) {
        // All of it is here: a body nobody reads holds no process.
        const held = new classes.Response(await response.arrayBuffer());
        release();
        const { body } = classes.getResponseState(held);
        return innerResponse(classes, response, [url], body);
      }
      return responseFromHost(response, url, signal, classes, release, {
        processEnd: end,
        holdRead,
        proxied: proxied !== undefined,
      });
    }, requestObject);
  };
  Object.defineProperty(guestFetch, 'name', { value: 'fetch', configurable: true });
  return guestFetch;
}

// Only the Request owns Undici's controller strongly. Even the upload producer can
// disappear during a stalled read, leaving no other root for the abort listener.
const activeRequests = new (primordials.SafeSet as SetConstructor)<Request>();

/** `socket.unref()` lets the process end before the answer, `ref()` waits for it again. */
function holdWhileRefed(socket: SocketRef | undefined, hold: () => () => void): () => void {
  let release: (() => void) | undefined = !socket || socket.refed ? hold() : undefined;
  let over = false;
  const drop = (): void => {
    release?.();
    release = undefined;
  };
  socket?.follow(() => {
    if (!socket.refed) drop();
    else if (!over) release ??= hold();
  });
  return () => {
    over = true;
    drop();
  };
}

/** The same lifetime owner serves Fetch and the existing native HTTP egress. */
function holdNetwork(
  run: (
    release: () => void,
    holdRead: HoldRead | undefined,
    end: AbortSignal | undefined,
    /** Runs as the process that asked; a same-realm child's not at all once it has ended. */
    owner: (run: () => void) => void,
  ) => Promise<Response>,
  request?: Request,
  lifetime?: 'socket' | SocketRef,
): Promise<Response> {
  assertGuestAlive();
  const own = lifetime === 'socket';
  const socket = own ? undefined : lifetime;
  let child = own ? undefined : sameRealmCallbacks();
  const root = !own && !child;
  const end = child?.end;
  const letGo = root
    ? holdWhileRefed(socket, () => holdHostIo(undefined, 'TCPSocketWrap'))
    : undefined;
  if (request) activeRequests.add(request);
  // The child can retire while a host operation is still pending.
  const holdRead = child && (() => child && holdHostIo(child, 'TCPSocketWrap'));
  const headers = holdRead?.();
  let released = false;
  const release = (): void => {
    if (!released) {
      released = true;
      if (request) activeRequests.delete(request);
      end?.removeEventListener('abort', release);
      headers?.();
      child = undefined;
      letGo?.();
    }
  };
  end?.addEventListener('abort', release, { once: true });
  if (end?.aborted) release();
  const owner = (task: () => void): void => {
    if (child) child.run(task);
    else if (root) task();
  };
  return run(release, holdRead, end, owner).then(
    (response) => {
      cpuResumes();
      headers?.();
      return response;
    },
    (error) => {
      cpuResumes();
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
  {
    type = 'basic',
    processEnd,
    holdRead,
    proxied,
  }: {
    readonly type?: 'basic' | 'cors';
    readonly processEnd?: AbortSignal | undefined;
    readonly holdRead?: HoldRead | undefined;
    readonly proxied?: boolean;
  },
): Response {
  if (response.type === 'opaque' || response.type === 'opaqueredirect')
    throw new NotImplementedError('fetch.opaqueResponse');
  const answered = new URL(proxied ? answeredAddress(response) : response.url);
  const stream =
    response.body === null
      ? null
      : networkBody(response.body, signal, release, processEnd, holdRead);
  if (stream === null) release();
  const body = stream && { stream, source: null, length: null };
  const urlList = response.redirected ? [url, answered] : [answered];
  return innerResponse(classes, response, urlList, body, type);
}

function innerResponse(
  classes: FetchClasses,
  { status, statusText, headers }: Response,
  urlList: URL[],
  body: BodyState | null,
  type: 'basic' | 'cors' = 'basic',
): Response {
  return classes.fromInnerResponse(
    classes.makeResponse({
      type,
      status,
      statusText,
      urlList,
      headersList: classes.getHeadersList(new classes.Headers(headers)),
      body,
    }),
    'immutable',
  );
}

/** `node:http` gives pairs: their names keep their case on the wire, which `Headers` lowers. */
const headerPairs = (headers: HeadersInit = []): [string, string][] =>
  Array.isArray(headers) ? (headers as [string, string][]) : [...new Headers(headers)];

/**
 * Preserve ADR-0181's native streaming HTTP transport, sharing only the body/ref
 * owner. Keeps the host's `'cors'` type: `node:http` reads it to know CORS may
 * have hidden headers (`content-encoding`).
 */
export function createNodeNetworkFetch(
  classes: FetchClasses,
  nativeFetch: typeof fetch,
): NodeNetworkFetch {
  const send = uploadingFetch(nativeFetch);
  // Read once, before a program can define one. A Node host's `fetch` sends the program's own.
  const browser = browserGlobals().location !== undefined;
  const transport: NodeNetworkFetch = (url, asked, lifetime) =>
    holdNetwork(
      async (release, holdRead, childEnd) => {
        const init = browser
          ? {
              ...asked,
              headers: outsideHeaders(
                lifetime === 'socket' ? 'net.Socket' : 'http.request',
                new URL(url),
                headerPairs(asked.headers),
              ),
            }
          : asked;
        // A socket (net, `http/socket.ts`) owns both the loop ref and the exchange abort controller.
        const end = lifetime === 'socket' ? undefined : commandHttpEnd();
        const receive = (response: Response, finish: () => void) =>
          responseFromHost(
            response,
            new URL(url),
            init.signal ?? new AbortController().signal,
            classes,
            finish,
            {
              type: response.type === 'cors' ? 'cors' : 'basic',
              processEnd: end ?? childEnd,
              holdRead,
            },
          );
        if (!end) return receive(await send(url, init), release);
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
          send(url, { ...init, signal: controller.signal }).then(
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
    upgradeHeaders,
    loop: {
      ref,
      unref,
      get processEnd() {
        return commandHttpEnd();
      },
    },
  });
}
