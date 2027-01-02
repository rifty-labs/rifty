/**
 * Bridge between the Service Worker and the realm that owns the
 * `/preview/<port>/*` handler.
 *
 * The owner is a window, selected by a {@link PreviewOwnerBinding}
 * ({@link FirstWindowOwnerBinding} by default, ADR-0125). The interceptor
 * asks the binding to resolve the owner and to subscribe its readiness
 * listener, then forwards each fetch over a fresh `MessageChannel`.
 *
 * Wire format (ADR-0017 phase 1 streaming, plus the ADR-0031 receive-side
 * validation, refined by ADR-0040 into a frame+routing version split):
 *
 *   client→sw  : { type: 'rifty:preview:ready',   frameVersion, routingVersion,
 *                  ownerToken?: string,
 *                  ports?: number[] }            // the ports the window serves, of which
 *                                                // project; additive optional per ADR-0031.
 *   client→sw  : { type: 'rifty:preview:goodbye', frameVersion, routingVersion,
 *                  ownerToken?: string,
 *                  ports?: number[] }            // teardown
 *   sw→client  : { type: 'rifty:preview:request', frameVersion, routingVersion,
 *                  requestId,
 *                  request: { port, url, method, headers, body?: Uint8Array } }
 *                  with `replyPort: MessagePort` in the transfer list. Both
 *                  version fields are mandatory on every data frame
 *                  (ADR-0031/ADR-0040) — receivers validate at decode time
 *                  and reject mismatched peers with a structured error
 *                  carrying both `(expected, got)` pairs.
 *   client→sw  : { status, statusText, headers, frameVersion, routingVersion,
 *                  body: ReadableStream<Uint8Array> | Uint8Array | null }
 *                  via replyPort — the stream is *transferred* in the
 *                  postMessage transfer list when the runtime supports
 *                  transferable `ReadableStream`.
 *
 * Handshake semantics: until the SW sees a `rifty:preview:ready` from a given
 * client, fetches for that client wait, bounded by a 3-second timeout that
 * 503s with a clear message. This eliminates the race where the very first
 * iframe fetch races the bridge subscription and previously returned
 * `503 No client`.
 *
 * Fallback for older Safari / Workers without transferable `ReadableStream`
 * support: `chooseBodyTransport()` decides per response which carrier to use.
 * The contract on the SW side accepts either shape — `new Response(body, init)`
 * handles a `ReadableStream`, an `ArrayBuffer`/`Uint8Array`, or `null`
 * natively.
 */

import {
  DEFAULT_PREVIEW_PREFIX,
  PREVIEW_ADDRESS_TIMING,
  PREVIEW_TRANSPORT_ERROR_HEADER,
  buildPreviewPath,
  isLoopbackUrl,
  normalizePreviewPrefix,
  parsePreviewPath,
} from '@riftydev/io';
import { packSerializedResponse } from './body-transport.ts';
import { FirstWindowOwnerBinding } from './owner-binding-window.ts';
import type { PreviewOwnerResolver } from './owner-resolver.ts';
import { asDownload, downloadUrl } from './preview-download.ts';
import { type PreviewFrame, PreviewFrames } from './preview-frames.ts';
import type { PreviewOwnerBinding } from './preview-owner-binding.ts';
import { REDIRECTS } from './preview-redirect.ts';
import {
  SW_ERROR_PROTOCOL_VERSION_MISMATCH,
  SW_FRAME_VERSION,
  SW_PREVIEW_GOODBYE,
  SW_PREVIEW_READY,
  SW_PREVIEW_REQUEST,
  SW_ROUTING_VERSION,
  type SerializedRequest,
  type SerializedResponse,
  type SwProtocolVersionMismatchError,
  createTransportErrorToken,
} from './protocol.ts';
import { type PreviewMatch, forEventSource, routePreview } from './route-preview.ts';

export { canTransferReadableStream, packSerializedResponse } from './body-transport.ts';
export { FirstWindowOwnerBinding } from './owner-binding-window.ts';
export type { FirstWindowOwnerBindingOptions } from './owner-binding-window.ts';
export { FirstWindowOwnerResolver } from './owner-resolver.ts';
export type { PreviewOwnerResolver } from './owner-resolver.ts';
export type {
  PreviewOwnerBinding,
  ReadinessOutcome,
  ReadinessSignal,
  ReadinessSubscription,
} from './preview-owner-binding.ts';
export type { SerializedRequest, SerializedResponse } from './protocol.ts';

export type PreviewHandler = (req: SerializedRequest) => Promise<SerializedResponse>;

const PREVIEW_READY_HEARTBEAT_MS = 1_000;

export interface PreviewBridgeOptions {
  readonly ports?: readonly number[];
  readonly ownerToken?: string;
}

/**
 * Match a request URL against the `/preview/<port>/...` convention. Returns
 * `null` if the URL is not a preview request, otherwise the parsed `port` and
 * rewritten upstream path (`/` if the suffix was empty).
 *
 * Thin shape-adapter over `@riftydev/io.parsePreviewPath` — the canonical regex
 * and host primitives live in `@riftydev/io/preview-protocol` (ADR-0036). This
 * wrapper preserves the historical `{port, path}` shape SW callers use.
 */
export function matchPreviewUrl(
  pathname: string,
  previewPrefix?: string,
): { port: number; path: string } | null {
  const parsed = parsePreviewPath(pathname, previewPrefix);
  if (!parsed) return null;
  return { port: parsed.port, path: parsed.rest };
}

/**
 * Did this fetch originate *inside* the preview iframe (ADR-0074)? True for the
 * document **navigation** (`mode === 'navigate'` — `event.clientId` is empty,
 * `event.resultingClientId` is the iframe's own about-to-exist client) and for
 * every **subresource** (a non-empty `destination` like `'script'`/`'style'` —
 * `event.clientId` is the iframe client). Both must route to the controlling
 * window that owns the port, since the iframe's own client runs no
 * `setupPreviewBridge`. False for the page's own bare `fetch('/preview/…')`
 * warm-up (mode `'cors'`/`'no-cors'`, empty `destination`), which keeps the
 * ADR-0031 `resultingClientId || clientId` order.
 */
export function isPreviewFrameRequest(request: {
  mode: string;
  destination: string;
}): boolean {
  return request.mode === 'navigate' || request.destination !== '';
}

function isTopLevelPreviewNavigation(request: Request): boolean {
  return request.mode === 'navigate' && request.destination === 'document';
}

function matchPreviewReferrer(
  request: Request,
  origin: string,
  previewPrefix: string,
): { port: number } | null {
  if (!request.referrer) return null;
  const referrer = new URL(request.referrer);
  if (referrer.origin !== origin) return null;
  return matchPreviewUrl(referrer.pathname, previewPrefix);
}

/** Tells the page's script, before any other runs, that its document may take its prefix off. */
function markPreviewAddress(response: Response): Response {
  response.headers.append('server-timing', PREVIEW_ADDRESS_TIMING);
  return response;
}

/** Where a loopback server's redirect leads: the browser asks for it, from the same client. */
function loopbackHop(location: string | null, base: string): string | undefined {
  try {
    const next = location ? new URL(location, base) : undefined;
    return next && isLoopbackUrl(next) ? next.href : undefined;
  } catch {
    return undefined;
  }
}

function getScopeOrigin(scope: ServiceWorkerGlobalScope, requestUrl: URL): string {
  const locationOrigin = scope.location?.origin;
  if (locationOrigin) return locationOrigin;
  const registrationScope = scope.registration?.scope;
  if (registrationScope) return new URL(registrationScope).origin;
  return requestUrl.origin;
}

/**
 * Default timeout (ms) for the `rifty:preview:ready` handshake. If the main
 * thread does not signal readiness within this window of a preview fetch
 * arriving, the SW 503s instead of waiting forever.
 */
export const DEFAULT_READY_TIMEOUT_MS = 3_000;

/** Optional deployment configuration and owner/readiness hooks. */
export interface MessageHandlerHooks {
  /** Static SW's captured pathname prefix. Omitted means /preview/ (ADR-0409). */
  previewPrefix?: string;
  /** Per-SW-instance nonce stamped on rifty-synthesized 502/503 responses. */
  transportErrorToken?: string;
  /** Override the ready-handshake timeout. Defaults to `DEFAULT_READY_TIMEOUT_MS`. */
  timeoutMs?: number;
  /**
   * Override the {@link PreviewOwnerBinding} that the interceptor uses
   * to resolve owners and subscribe readiness. Defaults to
   * {@link FirstWindowOwnerBinding}.
   *
   * If both `binding` and `resolver` are supplied, `binding` wins and
   * `resolver` is ignored.
   */
  binding?: PreviewOwnerBinding;
  /**
   * Back-compat hook: override the {@link PreviewOwnerResolver} strategy
   * used by the default binding. Ignored when `binding` is supplied.
   *
   * Deprecation: ADR-0046 collapses owner resolution and readiness
   * behind {@link PreviewOwnerBinding}; swap the resolver via the
   * `binding` field instead.
   */
  resolver?: PreviewOwnerResolver;
}

export interface PreviewInterceptor {
  /** Removes the fetch and message listeners. */
  teardown(): void;
  /** True when `clientId` was served a `/preview/<port>/` document (ADR-0160 untrusted guest). */
  isPreviewDocumentClient(clientId: string, url?: string): boolean | Promise<boolean>;
}

/**
 * Install the SW-side fetch + message listeners and return a teardown handle.
 * The interceptor builds a {@link PreviewOwnerBinding} (or accepts one via
 * `hooks.binding`), calls `subscribeReadiness(scope)` to install its
 * listener, and wires each `/preview/<port>/*` fetch through `routePreview`.
 *
 * The static SW entry uses `installPreviewInterceptor` with its captured prefix.
 */
export function createPreviewInterceptor(
  scope: ServiceWorkerGlobalScope,
  hooks: MessageHandlerHooks = {},
): PreviewInterceptor {
  const previewPrefix = normalizePreviewPrefix(
    hooks.previewPrefix === undefined ? DEFAULT_PREVIEW_PREFIX : hooks.previewPrefix,
  );
  const transportErrorToken = hooks.transportErrorToken ?? createTransportErrorToken();
  const timeoutMs = hooks.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const frames = new PreviewFrames(scope, previewPrefix);
  // It starts, not for the first time: the host's bridges are there and name their ports again.
  const settledAt = scope.registration?.active ? Date.now() + 2 * PREVIEW_READY_HEARTBEAT_MS : 0;
  const binding =
    hooks.binding ??
    new FirstWindowOwnerBinding({
      ...(hooks.resolver !== undefined ? { resolver: hooks.resolver } : {}),
      isUntrustedSource: (id, url) => frames.isPreviewDocument(id, url),
      isSettling: () => Date.now() < settledAt,
    });
  const subscription = binding.subscribeReadiness(scope);
  /** Who asked for a navigation that was redirected, by the client it will result in. */
  const redirected = new Map<string, number | undefined>();
  /**
   * Requests with `same-origin` cookies another port led on, by client and address: they take none, to
   * their own port neither (Fetch, "response tainting"). Two at once to one address are told apart by
   * nothing.
   */
  const ledOn = new Set<string>();

  const fetchHandler = (event: FetchEvent): void => {
    const { clientId, request } = event;
    const resultingClientId = event.resultingClientId || '';
    const file = downloadUrl(request);
    const url = file ?? new URL(request.url);
    const scopeOrigin = getScopeOrigin(scope, url);
    const loopbackPort = Number(url.port || 80);
    // A program's page names its project's ports by their loopback address, as it would on localhost.
    const loopback =
      url.origin !== scopeOrigin &&
      url.protocol === 'http:' &&
      isLoopbackUrl(url) &&
      !frames.none &&
      frames.get(clientId) !== 'host' &&
      (binding.mayServe?.(scope, loopbackPort) ?? true);
    if (url.origin !== scopeOrigin && !loopback) return;
    const direct = loopback ? null : matchPreviewUrl(url.pathname, previewPrefix);
    const navigates = request.mode === 'navigate';
    // Under a narrower scope a page without its prefix leaves the SW with its first navigation.
    const wholeOrigin = scope.registration?.scope === `${scopeOrigin}/`;
    const route = (match: PreviewMatch, ownerClientId: () => string | null): Promise<Response> => {
      const answer = async (): Promise<Response> => {
        const author = redirected.has(resultingClientId)
          ? redirected.get(resultingClientId)
          : await authorOf(match.port);
        const wasLedOn = ledOn.delete(`${clientId} ${request.url}`);
        const response = await routePreview(
          scope,
          request,
          match,
          subscription.readiness,
          timeoutMs,
          ownerClientId(),
          binding,
          transportErrorToken,
          (port, path, relative) => {
            const names = matchPreviewUrl(path, previewPrefix) !== null;
            if (!file && direct && relative && (names || (navigates && wholeOrigin))) return null;
            // A page gets no prefix it can do without: a tab, or a CSP, keeps it from taking it off.
            const bare =
              !file &&
              port === match.port &&
              (relative || !names) &&
              (!direct || (navigates && wholeOrigin));
            return scopeOrigin + (bare ? '' : buildPreviewPath(port, previewPrefix).slice(0, -1));
          },
          author,
          wasLedOn ? 'omit' : request.credentials,
        );
        const leads = REDIRECTS.has(response.status) && request.redirect === 'follow';
        const to = response.headers.get('location');
        const next = loopback ? loopbackHop(to, request.url) : to;
        if (
          request.credentials === 'same-origin' &&
          (wasLedOn || author !== match.port) &&
          leads &&
          (loopback || to?.startsWith(scopeOrigin)) &&
          next
        )
          ledOn.add(`${clientId} ${next}`);
        // One that goes to another site comes back as another client (Chromium): it leaves an entry, an id and
        // a number, until the browser stops this idle worker.
        if (resultingClientId !== '' && REDIRECTS.has(response.status))
          redirected.set(resultingClientId, author);
        else redirected.delete(resultingClientId);
        return asDownload(request, forEventSource(request, response, transportErrorToken));
      };
      // An owner's `ready` may be waiting for the same: the request does not overtake it.
      return frames.restoring?.then(answer) ?? answer();
    };
    // A redirected navigation keeps the client it will result in.
    const known = frames.get(clientId) ?? frames.get(resultingClientId);
    const knownFrame = known === 'host' ? undefined : known;
    const referrerPort = matchPreviewReferrer(request, scopeOrigin, previewPrefix)?.port;
    const authorOf = async (port: number): Promise<number | undefined> => {
      const asking = frames.get(clientId);
      const askingPort = typeof asking === 'object' ? asking.port : undefined;
      if (navigates) {
        // Its `clientId` is the page it replaces (Chromium): no author, but the likelier of two.
        const ours = request.referrer.startsWith(`${scopeOrigin}/`);
        // Back through another site (a login), it is not the page's own. A form says `null` then; a link is
        // left with no more than the origin, and looks like one of the page at `/`, as all do under two policies.
        const unnamed =
          request.method === 'GET'
            ? request.referrer === `${scopeOrigin}/`
            : request.headers.get('origin') === 'null' ||
              /^(strict-)?origin$/.test(request.referrerPolicy);
        if (unnamed) return undefined;
        if (referrerPort !== undefined || !ours || frames.none) return referrerPort;
        return (await frames.author(request, askingPort ?? port))?.port;
      }
      if (asking) return askingPort;
      // Any page may name another in the `referrer` of its `fetch`.
      if (clientId === '') return referrerPort;
      return frames.none ? undefined : (await frames.identify(event))?.port;
    };

    if (loopback) {
      const port = loopbackPort;
      const asking = frames.get(clientId);
      // A port of another project, and a page of the host, go where they went.
      const answer = async (): Promise<Response> => {
        const frame = typeof asking === 'object' ? asking : await frames.identify(event);
        if (!frame) return fetch(request);
        const owner = await binding.resolveOwner(scope, request, '', frame.port);
        // The page's own port is closed, or two tabs have it: the port asked may be its project's, so not the machine's.
        if (!owner) return Response.error();
        if (!(await binding.ownsTogether?.(scope, owner.id, frame.port, port)))
          return fetch(request);
        // A site with TLS drops it to `http:`; the page is on `http://localhost`, which drops none. A `blob:` has none.
        const dropped =
          request.referrer === '' &&
          scopeOrigin.startsWith('https:') &&
          request.referrerPolicy !== 'no-referrer'
            ? (await scope.clients.get(clientId))?.url
            : undefined;
        const referrer = dropped?.startsWith(`${scopeOrigin}/`) ? dropped : undefined;
        const match = { port, path: url.pathname, address: request.url, referrer };
        const answered = await route(match, () => owner.id);
        // On localhost a server that ends the connection, or is gone, is no answer.
        const failed = answered.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER) === transportErrorToken;
        return failed ? Response.error() : answered;
      };
      event.respondWith(answer());
      return;
    }

    if (direct) {
      const frameClientId = resultingClientId || clientId;
      if (navigates) {
        const copiedTopLevel = isTopLevelPreviewNavigation(request);
        frames.set(frameClientId, { port: direct.port, copiedTopLevel }, false);
        event.waitUntil(frames.save());
      }
      const answer = route(direct, () => {
        // ADR-0097 extends ADR-0074: a frame's request goes to the window that owns the port. Some
        // browsers do not expose `request.destination` for later module requests, so a known
        // preview client id also keeps preview-prefixed subresources on this path.
        const frame = frames.get(navigates ? frameClientId : clientId);
        if (typeof frame === 'object') return frame.copiedTopLevel ? null : '';
        return isPreviewFrameRequest(request) ? null : frameClientId || null;
      });
      const takesOff = navigates && request.destination !== 'document' && wholeOrigin;
      event.respondWith(takesOff ? answer.then(markPreviewAddress) : answer);
      return;
    }

    /**
     * A document or a Worker. Served where it is: a redirect would cost a reloaded document its
     * `history.state` (ADR-0690).
     */
    const serve = (frame: PreviewFrame): Promise<Response> => {
      if (resultingClientId !== '') {
        frames.set(resultingClientId, frame, false);
        event.waitUntil(frames.save());
      }
      return route({ port: frame.port, path: url.pathname }, () =>
        frame.copiedTopLevel ? null : '',
      );
    };
    if (known === 'host') {
      frames.set(resultingClientId, 'host');
      return;
    }
    if (knownFrame || referrerPort !== undefined) {
      const frame = knownFrame ?? { port: referrerPort as number, copiedTopLevel: false };
      if (!knownFrame) frames.set(clientId, frame);
      event.respondWith(frames.after(event, frame).then(serve));
      return;
    }
    // One without a referrer may be a `noreferrer` link of the program.
    const fromElsewhere =
      request.referrer !== '' && !request.referrer.startsWith(`${scopeOrigin}/`);
    if (frames.none || (!clientId && (!navigates || fromElsewhere))) {
      frames.set(clientId, 'host');
      frames.set(resultingClientId, 'host');
      return;
    }
    // Once a client, and only while a program's page is open: the host's later requests pass by.
    event.respondWith(
      frames.identify(event).then((frame) => {
        if (frame) return frames.after(event, frame).then(serve);
        frames.set(resultingClientId, 'host');
        return fetch(request);
      }),
    );
  };

  scope.addEventListener('message', frames.onMessage);
  scope.addEventListener('fetch', fetchHandler);
  const activate = (event: ExtendableEvent): void => event.waitUntil(frames.restore());
  scope.addEventListener('activate', activate);
  return {
    teardown(): void {
      scope.removeEventListener('activate', activate);
      scope.removeEventListener('fetch', fetchHandler);
      scope.removeEventListener('message', frames.onMessage);
      subscription.teardown();
    },
    isPreviewDocumentClient: (clientId, url) => frames.isPreviewDocument(clientId, url),
  };
}

/**
 * Install the SW-side fetch listener. Call inside a Service Worker after
 * `activate`. The listener intercepts `/preview/<port>/*` requests, resolves
 * their owner through the default binding, then forwards each request to a
 * ready window.
 * Pass the captured script-URL prefix also used by the control PONG (ADR-0409).
 *
 * Returns a teardown function — useful in tests.
 */
export function installPreviewInterceptor(
  scope: ServiceWorkerGlobalScope,
  previewPrefix?: string,
  transportErrorToken?: string,
): () => void {
  const handle = createPreviewInterceptor(scope, { previewPrefix, transportErrorToken });
  return () => handle.teardown();
}

/** Requests a bridge of this page took, shared by every copy of this or a later version on it (two bundles, a module reload). */
function takenPreviewRequests(): WeakSet<MessageEvent> {
  const key = Symbol.for('rifty.service-worker.taken-preview-requests.v1');
  const page = globalThis as { [key: symbol]: WeakSet<MessageEvent> | undefined };
  page[key] ??= new WeakSet();
  return page[key];
}

/**
 * The SW sends by its own view of readiness, so a request can meet a page that does not serve its
 * port: the goodbye is still queued, the request was already on its way, or the SW waited for a page
 * that came up with another port. Only the page can settle it: once every listener has seen the
 * request, whatever their order.
 */
function answerUntakenRequest(event: MessageEvent): void {
  const data = event.data as { type?: string; request?: SerializedRequest };
  if (data?.type !== SW_PREVIEW_REQUEST || !data.request) return;
  const { port } = data.request;
  setTimeout(() => {
    if (takenPreviewRequests().has(event)) return;
    event.ports[0]?.postMessage({
      status: 503,
      statusText: '',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: new TextEncoder().encode(`No client to serve preview port ${String(port)}`),
      transportError: 'sw',
    } satisfies SerializedResponse);
  });
}

/**
 * Main-thread side. Listens for `rifty:preview:request` messages from the SW
 * and dispatches each to the given handler. Posts the
 * `rifty:preview:ready` handshake to the active SW on init so the SW knows
 * this client is subscribed; posts `rifty:preview:goodbye` on teardown.
 * Returns a teardown function. From the first bridge on, the page answers 503 for
 * every request no bridge took.
 */
export function setupPreviewBridge(
  handler: PreviewHandler,
  opts: PreviewBridgeOptions = {},
): () => void {
  if (!('serviceWorker' in navigator)) return (): void => {};
  const ownedPorts = opts.ports && opts.ports.length > 0 ? new Set(opts.ports) : null;
  const container = navigator.serviceWorker;
  let registration: ServiceWorkerRegistration | undefined;
  const readRegistration = (): void => {
    container.getRegistration().then(
      (found) => {
        registration = found;
      },
      () => {},
    );
  };
  readRegistration();
  /** The newer worker that waited at the last beat. */
  let waited: ServiceWorker | null = null;
  /**
   * A newer worker installs, or has just: Chromium stops the controller to swap them. A post in that stop
   * starts it again with no hurry to stop, and the next beat keeps it: the update waits up to 5 min (#2065).
   * One that still waits a beat later is not swapped in at once: the controller serves on, and where it was
   * started again only the beat tells it the ports.
   */
  const makesWay = (): boolean =>
    registration?.installing != null ||
    (registration?.waiting != null && registration.waiting !== waited);
  const announceReady = (): void => {
    if (!makesWay()) postHandshake(SW_PREVIEW_READY, opts);
  };
  const beat = (): void => {
    announceReady();
    waited = registration?.waiting ?? null;
  };
  const controllerChanged = (): void => {
    // Of the one before. The new one hears at once.
    registration = undefined;
    readRegistration();
    announceReady();
  };
  const readyHeartbeat = setInterval(beat, PREVIEW_READY_HEARTBEAT_MS);
  const listener = async (event: MessageEvent): Promise<void> => {
    const data = event.data as {
      type?: string;
      frameVersion?: string;
      routingVersion?: string;
      request?: SerializedRequest;
    };
    if (data?.type !== SW_PREVIEW_REQUEST || !data.request) return;
    if (ownedPorts && !ownedPorts.has(data.request.port)) return;
    const replyPort = event.ports[0];
    if (!replyPort) return;
    takenPreviewRequests().add(event);
    // ADR-0031 / ADR-0040 — every data frame carries both `frameVersion` and
    // `routingVersion`; receivers validate both at decode time. On mismatch
    // we reply with a structured error carrying both `(expected, got)` pairs
    // and do NOT invoke the user handler so cross-version drift cannot
    // trigger side effects.
    const gotFrame =
      typeof data.frameVersion === 'string' ? data.frameVersion : String(data.frameVersion);
    const gotRouting =
      typeof data.routingVersion === 'string' ? data.routingVersion : String(data.routingVersion);
    if (gotFrame !== SW_FRAME_VERSION || gotRouting !== SW_ROUTING_VERSION) {
      const mismatch: SwProtocolVersionMismatchError = {
        kind: SW_ERROR_PROTOCOL_VERSION_MISMATCH,
        expected: { frame: SW_FRAME_VERSION, routing: SW_ROUTING_VERSION },
        got: { frame: gotFrame, routing: gotRouting },
        message:
          `preview request protocol version mismatch: got frame=${gotFrame} routing=${gotRouting}, ` +
          `want frame=${SW_FRAME_VERSION} routing=${SW_ROUTING_VERSION}`,
      };
      // Surface the drift on the main-thread console: without this, the
      // mismatched peer just sees a blank `/preview/...` page (the SW maps the
      // structured error to HTTP/503). This is the only page-side breadcrumb
      // when `SW_FRAME_VERSION`/`SW_ROUTING_VERSION` bumps and a stale SW
      // survives the upgrade.
      console.error('[rifty/service-worker] preview request protocol mismatch', {
        expected: mismatch.expected,
        got: mismatch.got,
      });
      replyPort.postMessage({ error: mismatch });
      return;
    }
    try {
      const resp = await handler(data.request);
      const { message, transfer } = await packSerializedResponse(resp);
      replyPort.postMessage(message, transfer);
    } catch (err) {
      replyPort.postMessage({ error: (err as Error).message });
    }
  };
  navigator.serviceWorker.addEventListener('message', listener);
  // Stays after teardown; the same function registers once.
  navigator.serviceWorker.addEventListener('message', answerUntakenRequest);
  navigator.serviceWorker.addEventListener('controllerchange', controllerChanged);
  announceReady();
  return (): void => {
    try {
      if (!makesWay()) postHandshake(SW_PREVIEW_GOODBYE, opts);
    } finally {
      clearInterval(readyHeartbeat);
      navigator.serviceWorker.removeEventListener('controllerchange', controllerChanged);
      navigator.serviceWorker.removeEventListener('message', listener);
    }
  };
}

function postHandshake(
  type: typeof SW_PREVIEW_READY | typeof SW_PREVIEW_GOODBYE,
  opts: PreviewBridgeOptions,
): void {
  const controller = navigator.serviceWorker.controller;
  if (!controller) return;
  const message: {
    type: typeof SW_PREVIEW_READY | typeof SW_PREVIEW_GOODBYE;
    frameVersion: string;
    routingVersion: string;
    ports?: number[];
    ownerToken?: string;
  } = {
    type,
    frameVersion: SW_FRAME_VERSION,
    routingVersion: SW_ROUTING_VERSION,
  };
  if (opts.ports && opts.ports.length > 0) {
    message.ports = [...opts.ports];
  }
  if (opts.ownerToken) {
    message.ownerToken = opts.ownerToken;
  }
  controller.postMessage(message);
}
