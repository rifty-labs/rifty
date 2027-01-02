/**
 * Shared wire-format constants and message-shape types between the main thread
 * (`@riftydev/service-worker` host) and the Service Worker script (`sw.ts`).
 *
 * ADR-0016 keeps the SW source in TypeScript and bundles it for the host.
 * ADR-0031 mandates per-frame version validation: every wire frame carries the
 * versions; the receiver refuses to honour a mismatched peer.
 * ADR-0040 splits versioning into two orthogonal contracts:
 *   - `SW_FRAME_VERSION` — wire-frame data shapes (this module).
 *   - `SW_ROUTING_VERSION` — addressing scheme (in `@riftydev/io/preview-protocol`),
 *     preview-frame port context (ADR-0097), and owner routing / fallback rules
 *     in the owner bindings.
 * Both must match for a peer to be accepted. A mismatch on either side
 * triggers the same `PROTOCOL_VERSION_MISMATCH` path with both `(expected,
 * got)` pairs in the diagnostic so the host can distinguish frame-skew from
 * routing-skew.
 */

import type { PreviewTransportErrorSource } from '@riftydev/io';

/**
 * Wire-frame data version. Stamped onto every outgoing frame and validated
 * by the receiver at decode time. Pins the shape of every interface in this
 * module — {@link SwPingFrame}, {@link SwPongFrame},
 * {@link SwPreviewReadyFrame}, {@link SwPreviewGoodbyeFrame}, the
 * `SW_PREVIEW_REQUEST` envelope, {@link SerializedRequest},
 * {@link SerializedResponse}.
 *
 * Bump on: any change to a frame's field set, field type, or per-field
 * semantics. Additive optional fields with a documented default do NOT
 * require a bump — receiver treats `undefined` as the default (ADR-0031
 * SemVer-major rule, frame side).
 *
 * Does NOT cover the URL convention (`/preview/<port>/...`) or the upstream
 * `localhost:<port>` Host synthesis — those are pinned by
 * {@link SW_ROUTING_VERSION} (they live in `@riftydev/io/preview-protocol`).
 */
export const SW_FRAME_VERSION = '1';

/**
 * Addressing-scheme and owner-routing version. Stamped alongside
 * {@link SW_FRAME_VERSION} on every wire frame; receivers validate both.
 *
 * Pins:
 *   - The URL convention exported from `@riftydev/io/preview-protocol`:
 *     `PREVIEW_PREFIX_RE`, `PREVIEW_LOCAL_HOST`, the shape of
 *     `synthesizePreviewUrl(path, port?)`, and the shape of `parsePreviewPath`.
 *   - The owner-fallback and owner-scoping rules in the preview owner bindings:
 *     prefer `FetchEvent.clientId`, fall back to a controlled window, prefer an
 *     already-ready window for no-clientId copied preview URLs. The
 *     warn/mismatch dedup key shapes are part of the contract.
 *   - Window owners advertise an additive `ports` field and are resolved
 *     port-keyed for falsy-clientId preview traffic (ADR-0160, extends ADR-0040;
 *     relates ADR-0123/0125): a unique ready window owning the port -> route;
 *     multiple -> 503 isolation. A window advertising no ports keeps the
 *     legacy ready-window fallback.
 *   - Window `rifty:preview:ready` frames are rejected when the SW has served
 *     that clientId a `/preview/<port>/` document (ADR-0160 anti-hijack; keyed
 *     on the SW-served-nav fact and the client's creation URL, so
 *     `history.pushState` cannot defeat it).
 *   - Preview-frame port context in `./preview-bridge.ts` (ADR-0097): once an
 *     iframe commits `/preview/<port>/`, same-origin root requests from that
 *     iframe's `FetchEvent.clientId` (or a same-origin `/preview/<port>/`
 *     request referrer after reload) route to the same port. A page takes the
 *     prefix off its own address, so an unknown client is told by its creation
 *     URL and a navigation without a client by the page that started it (ADR-0690).
 *
 * Bump on: changes to the URL regex shape, the `synthesizePreviewUrl` return
 * shape / synthesized Host, the resolver fallback order, the
 * window port claim scope, the window anti-hijack rejection, the
 * preview-frame port context, or the mismatch / first-window-warn dedup key
 * shape.
 *
 * Does NOT cover wire-frame data shapes — those are pinned by
 * {@link SW_FRAME_VERSION}.
 */
// '7': one configurable preview pathname across producers/consumers (ADR-0409).
// '8': per-SW-instance transportErrorToken on SW_PONG (refreshed across SW idle restarts) + out-of-band SerializedResponse.transportError provenance.
// '9': a preview page's address has no prefix; the SW asks pages for their navigations (ADR-0690).
export const SW_ROUTING_VERSION = '9';

export const SW_PING = '__rifty_sw_ping__';
export const SW_PONG = '__rifty_sw_pong__';
export const SW_PREVIEW_READY = 'rifty:preview:ready';
export const SW_PREVIEW_GOODBYE = 'rifty:preview:goodbye';
export const SW_PREVIEW_REQUEST = 'rifty:preview:request';

/**
 * An uncontrolled page asks the active worker to claim it: `activate` claimed before the page
 * existed (hard reload; unregister then register while another client lives).
 */
export const SW_CLAIM = 'rifty:sw:claim';

/** Discriminator constant for the SW→client request frame. */
export type SwPreviewRequestType = typeof SW_PREVIEW_REQUEST;

/**
 * Ping/pong handshake frames used for SW liveness checks. New hosts transfer a
 * dedicated reply `MessagePort` with each ping; the SW replies on that port so
 * a pong proves the exact attempt. A zero-port ping retains the legacy
 * `event.source` reply path.
 */
export interface SwPingFrame {
  type: typeof SW_PING;
  frameVersion: string;
  routingVersion: string;
}

export interface SwPongFrame {
  type: typeof SW_PONG;
  frameVersion: string;
  routingVersion: string;
  from: 'service-worker';
  /** Captured SW configuration; omitted means /preview/ (ADR-0409). */
  previewPrefix?: string;
  /** Per-SW-instance random nonce stamped on rifty-synthesized 502/503 responses (omitted for untrusted preview document clients). */
  transportErrorToken?: string;
}

/**
 * Sent by the controlled window when its preview-bridge is subscribed and
 * ready to handle `/preview/<port>/*` fetches. Until the SW sees this frame
 * from a client, fetches for that client wait (bounded by a timeout).
 */
export interface SwPreviewReadyFrame {
  type: typeof SW_PREVIEW_READY;
  frameVersion: string;
  routingVersion: string;
  ports?: number[];
  ownerToken?: string;
}

/**
 * Sent on `pagehide`/`beforeunload` from the main thread, or detected by the
 * SW via `controllerchange`, to drop the client from the ready set so future
 * fetches don't hang on a defunct client.
 */
export interface SwPreviewGoodbyeFrame {
  type: typeof SW_PREVIEW_GOODBYE;
  frameVersion: string;
  routingVersion: string;
  ports?: number[];
  ownerToken?: string;
}

/**
 * SW→client request frame payload (the actual HTTP-ish request data, sibling
 * of the wire-envelope fields like `type`/`frameVersion`/`routingVersion`/
 * `requestId`).
 */
export interface SerializedRequest {
  port: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array | null;
  /**
   * What the browser asks for, as `Sec-Fetch-Mode` and `Sec-Fetch-Dest` say it on localhost: a file to
   * save is a navigation to nothing (`''`). Additive: an older SW sends none.
   */
  browser?: {
    readonly mode: RequestMode;
    readonly destination: RequestDestination;
    readonly from?: number | undefined;
    readonly referrer?: string;
    readonly policy?: ReferrerPolicy;
    /** Whether it takes the project's cookies, and keeps those of its answer; none: it does not. */
    readonly credentials?: RequestCredentials;
  };
}

/**
 * client→SW response frame payload, sent over the reply `MessagePort`
 * attached to the request. `body` can be a transferable `ReadableStream`
 * (zero-copy on browsers that support it), a `Uint8Array` (drained-into-
 * memory fallback for older Safari / Workers), or `null` for empty bodies.
 *
 * Lives here alongside {@link SerializedRequest} because the request/response
 * pair forms one wire contract; `body-transport.ts` re-exports it through
 * {@link preview-bridge.ts} so the bundling-time version stamping can stay
 * with the transport helpers.
 */
export interface SerializedResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body?: ReadableStream<Uint8Array> | Uint8Array | null;
  /** Out-of-band provenance when rifty synthesized this response (no upstream guest response). */
  transportError?: PreviewTransportErrorSource;
}

/** Generate a fresh per-SW-instance random nonce for preview transport-error provenance. */
export function createTransportErrorToken(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * On the SW scope while preview routing is installed there: the sync-fs handshake states the part by
 * it. A registered symbol: the package root and `internal/*` hold a copy of this module each (ADR-0622).
 */
export const ROUTES_PREVIEW = Symbol.for('rifty.service-worker.routes-preview.v1');

interface ProvenSwTokenEntry {
  readonly token: string;
  readonly previewPrefix?: string;
}

function provenTransportErrorTokens(): WeakMap<object, ProvenSwTokenEntry> {
  const key = Symbol.for('rifty.service-worker.proven-transport-error-tokens.v2');
  const host = globalThis as { [key: symbol]: WeakMap<object, ProvenSwTokenEntry> | undefined };
  host[key] ??= new WeakMap();
  return host[key];
}

/** Record the proven per-SW-instance transport-error nonce (and optional previewPrefix) for an active SW controller. */
export function recordSwTransportErrorToken(
  controller: object,
  token: string,
  previewPrefix?: string,
): void {
  provenTransportErrorTokens().set(
    controller,
    previewPrefix === undefined ? { token } : { token, previewPrefix },
  );
}

/** Read the proven per-SW-instance transport-error nonce for an active SW controller. */
export function getSwTransportErrorToken(
  controller: object | null | undefined,
): string | undefined {
  return controller ? provenTransportErrorTokens().get(controller)?.token : undefined;
}

/** Read the proven per-SW-instance nonce and previewPrefix for an active SW controller. */
export function getSwTransportErrorRecord(
  controller: object | null | undefined,
): ProvenSwTokenEntry | undefined {
  return controller ? provenTransportErrorTokens().get(controller) : undefined;
}

/**
 * Discriminator for the protocol-version-mismatch error posted from the main
 * thread back to the SW when it receives a {@link SW_PREVIEW_REQUEST} frame
 * whose `frameVersion` or `routingVersion` does not match the expected pair.
 * The SW maps this to a 503 response (ADR-0031, refined by ADR-0040).
 */
export const SW_ERROR_PROTOCOL_VERSION_MISMATCH = 'PROTOCOL_VERSION_MISMATCH';

/**
 * Structured error returned by the main-thread bridge when a peer frame
 * carries a `frameVersion` or `routingVersion` that does not match the local
 * expected pair. Receivers should map this to a 503 ("protocol version
 * mismatch") response.
 *
 * ADR-0031 / ADR-0040 — every wire frame between the SW and the main thread
 * carries both versions; the receiver validates at decode time and refuses
 * to act on a mismatched peer. The `expected` and `got` pairs let the host
 * distinguish frame-skew (likely fresh SW + stale page) from routing-skew
 * (likely misconfigured `@riftydev/io` import).
 */
export interface SwProtocolVersionMismatchError {
  kind: typeof SW_ERROR_PROTOCOL_VERSION_MISMATCH;
  expected: { frame: string; routing: string };
  got: { frame: string; routing: string };
  message: string;
}
