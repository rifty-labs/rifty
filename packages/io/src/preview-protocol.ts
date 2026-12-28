/**
 * Preview-protocol addressing primitives — single source of truth for the
 * `/preview/<port>/...` URL convention, plus the legacy explicit-HMR
 * `preview.local` host constant, shared between `@riftydev/service-worker`
 * and `@riftydev/net`.
 *
 * Per ADR-0036 the regex and host literal live here so a routing-scheme change
 * is a one-edit change rather than a multi-package hunt for inlined copies. Both
 * SW and net depend on `@riftydev/io`, keeping imports top-down (ADR-0012, ADR-0035).
 *
 * Module shape is pinned by `SW_ROUTING_VERSION` (ADR-0040); wire-frame shapes by
 * `SW_FRAME_VERSION` (ADR-0031, refined by ADR-0040). Both constants are stamped
 * on every SW↔main frame so addressing-shape and frame-shape drift are distinct failures.
 */

export const DEFAULT_PREVIEW_PREFIX = '/preview/';

/**
 * Authoritative source tag for a rifty-synthesized preview transport error
 * (carried out-of-band across internal bridge frames, never injected into
 * upstream guest HTTP headers).
 */
export type PreviewTransportErrorSource = 'sw' | 'bridge' | 'no-listener';

/**
 * Response header stamped ONLY by the Service Worker on rifty-synthesized
 * 502/503 responses (from the SW itself or from an internal bridge frame carrying
 * `transportError`), using the SW's per-SW-instance random nonce negotiated in
 * `SW_PONG` (refreshed across SW idle restarts). Real upstream guest responses
 * are never modified.
 */
export const PREVIEW_TRANSPORT_ERROR_HEADER = 'x-rifty-preview-error';

/**
 * True when a preview response came from an upstream guest server (any real
 * HTTP status >= 100, including Vite's `403 Blocked request` and real guest
 * 502/503 responses even if the guest sets `x-rifty-preview-error`).
 * False for `Response.error()` / opaque / `NaN` statuses (`!(status >= 100)`)
 * and for rifty-synthesized 502/503 transport errors matching the controlling
 * SW's per-SW-instance `expectedToken` (or any non-empty marker when no
 * non-empty token is supplied).
 */
export function isPreviewUpstreamResponse(
  response: Pick<Response, 'status' | 'headers'>,
  expectedToken?: string,
): boolean {
  if (!(response.status >= 100)) return false;
  if (response.status !== 502 && response.status !== 503) return true;
  const marker = response.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER);
  if (expectedToken !== undefined && expectedToken !== '') return marker !== expectedToken;
  return marker === null || marker === '';
}

/**
 * Regex matching the `/preview/<port>/...` request path the SW intercepts.
 * Groups: 1 = `<port>` digits; 2 = optional suffix (`/foo/bar`), empty for the
 * bare `/preview/<port>` form. Exported so adapters can match without re-deriving
 * the pattern; canonical helper is {@link parsePreviewPath}.
 */
export const PREVIEW_PREFIX_RE = /^\/preview\/(\d+)(\/.*)?$/;

/** Canonical absolute pathname prefix (ADR-0409); never decode escaped bytes twice. */
export function normalizePreviewPrefix(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reject raw controls before URL parsing strips them.
    /[\\?#\u0000-\u001f\u007f]|%2f|%5c/i.test(value)
  ) {
    throw new TypeError('previewPrefix must be an absolute pathname without encoded separators');
  }
  // Append before URL parsing so a literal trailing space becomes %20, not trimmed.
  const path = new URL(value.endsWith('/') ? value : `${value}/`, 'http://localhost').pathname;
  if (path.startsWith('//')) throw new TypeError('previewPrefix must have one leading slash');
  return path;
}

/** Same captures as PREVIEW_PREFIX_RE; safe to transport into generated WebSocket code. */
export function previewPrefixPattern(prefix: string = DEFAULT_PREVIEW_PREFIX): RegExp {
  const normalized = normalizePreviewPrefix(prefix);
  if (normalized === DEFAULT_PREVIEW_PREFIX) return PREVIEW_PREFIX_RE;
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped}(\\d+)(/.*)?$`);
}

/** Preserve existing decimal-port semantics; admission belongs to the port owner. */
export function buildPreviewPath(port: number, prefix: string = DEFAULT_PREVIEW_PREFIX): string {
  return `${normalizePreviewPrefix(prefix)}${port}/`;
}

/**
 * Synthetic host kept for the EXPLICIT `setupHmrBridge`/devMode legacy path
 * (never a real DNS name — `.local` is mDNS-reserved). The SW preview path no
 * longer uses it: {@link synthesizePreviewUrl} emits `localhost` so guest
 * servers see the Host a real local dev run would.
 */
export const PREVIEW_LOCAL_HOST = 'preview.local';

/**
 * Build the upstream URL the SW forwards to the owning client. `path` is the
 * post-prefix portion of the request (e.g. `/foo` for `/preview/3000/foo`).
 * The host is `localhost:<port>` — exactly what a real local dev run puts in
 * `Host` — so host-derived consumers (`@hono/node-server`) keep the original
 * preview port and generic host allow-lists can be retired at the protocol
 * layer. Scheme is hard-coded `http://`: the request never leaves the
 * page realm, so there is nothing to negotiate over TLS. Addressing change =
 * SW_ROUTING_VERSION bump.
 */
export function synthesizePreviewUrl(path: string, port?: number): string {
  const host = port === undefined ? 'localhost' : `localhost:${port}`;
  return `http://${host}${path}`;
}

/**
 * Parse a pathname against {@link previewPrefixPattern}. Returns `null` for a
 * non-preview path; otherwise `port` (decimal int) and `rest` after the prefix.
 * `rest` is `/` for the bare `/preview/<port>` form, matching what the SW needs
 * to synthesise an upstream URL.
 */
export function parsePreviewPath(
  path: string,
  prefix: string = DEFAULT_PREVIEW_PREFIX,
): { port: number; rest: string } | null {
  const m = previewPrefixPattern(prefix).exec(path);
  if (!m) return null;
  const port = Number.parseInt(m[1]!, 10);
  const rest = m[2] ?? '/';
  return { port, rest };
}

// SW ↔ preview page (ADR-0690). Each type names its version: a peer of another version neither asks
// nor answers.

/**
 * SW → page, a `Server-Timing` name on a frame's document: the only answer header a page reads
 * synchronously. Absent (an older SW, a scope narrower than the origin): the page keeps its prefix.
 */
export const PREVIEW_ADDRESS_TIMING = 'rifty-preview-address-v1';
/** SW → page, with a token and a {@link PreviewOpenerQuestion}; answered `boolean` on the transferred port. */
export const PREVIEW_OPENER_ASK = 'rifty:preview:opener/v1';
/** An `about:` child of the asked page → SW: I belong to `token`'s page. */
export const PREVIEW_CHILD_CLAIM = 'rifty:preview:child/v1';
/** SW → page that goes back or forward: the `key` of the entry it goes to, on the transferred port. */
export const PREVIEW_RETURN_ASK = 'rifty:preview:return/v1';
/**
 * Page → SW: I answer {@link PREVIEW_OPENER_ASK}; `entries` of its history: `url`, `key`, and `own` of
 * those this document made.
 */
export const PREVIEW_PAGE_LISTENS = 'rifty:preview:listens/v1';
/** A frame's page that goes → SW, with the same `entries`. */
export const PREVIEW_PAGE_LEFT = 'rifty:preview:left/v1';
/**
 * Page → SW: the fragment of a request whose answer is saved, not shown. Behind it is the path to
 * ask for, and the request's own path ends in the link's name: the browser names the file by it. A
 * link without a name: nothing behind it.
 */
export const PREVIEW_DOWNLOAD_MARK = '#rifty-download=';
/**
 * Page → SW: the query of `<prefix><port>/` that asks to be redirected to what follows, a neighbour's
 * `http://localhost:<port>/…`: the SW knows whether the project listens there.
 */
export const PREVIEW_LOCALHOST_MARK = '?rifty-localhost=';

export interface PreviewOpenerQuestion {
  /** A navigation of a browsing context without an address of its own: did you start it? */
  readonly navigation: {
    readonly url: string;
    readonly newWindow: boolean;
  } | null;
  /** The `about:` or `blob:` address of who asks: have your children there claim themselves first. */
  readonly nameless: string | null;
  /** Is this your address? Then the navigation it refers from is taken for yours; nothing else is asked. */
  readonly at?: string;
}
