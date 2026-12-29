# @riftydev/service-worker

Service Worker source + main-thread registration helpers + the wire protocol
that ties the two sides together.

The SW source-of-truth lives here in TypeScript (ADR-0016) and is bundled into
`apps/playground/public/sw.js` by `apps/playground/build/sw-plugin.ts` at dev
and build time; the package itself never publishes the generated JS.

## What lives here

### Composition — the SW's parts

`sw.ts` (`./sw`) composes three parts, each an internal entry (no public promise): the
lifecycle and ping (`./internal/sw-lifecycle`: install/activate/claim, `SW_CLAIM`, `SW_PING`),
preview routing (`./internal/sw-preview`, `installPreviewRouting`, net's part) and the sync-fs
bridge child processes need (`./internal/sw-sync-fs`, `installSyncFsInterceptor`, ADR-0539). A
composition without preview routing calls the lifecycle and the sync-fs bridge alone (the
frontend-build set's `tests/no-coi/fixtures/no-coi-frontend-build-sw.ts`); its PONG carries
no prefix and no transport-error token. The sync-fs handshake answer states the parts installed on
the SW's scope (`parts`; a host lists nothing); `connectSyncFsBridge` reads `routesPreview`, true for an answer
without `parts` (stock's older `sw.js`); the no-COI page refuses `startBin` when it is false.
ADR-0622 2026-12-26, 2026-12-29.

### Preview routing — `/preview/<port>/...`

The SW intercepts `/preview/<port>/...` fetches in the controlled page and
forwards them to the window whose `setupPreviewBridge` serves that port. A Worker
owns no preview port (ADR-0123).

- URL convention + upstream `localhost:<port>` Host synthesis:
  `@riftydev/io/preview-protocol`, ADR-0036 (+ ADR-0189 D3).
- SW-side wiring: `installPreviewRouting(self)` in `sw.ts` (`sw-preview.ts` /
  `preview-bridge.ts`).
- After a restart or an update (`registration.active` is set as the script starts) the SW waits up to
  2 s for the page to name its ports again, one frame a bridge. So a port nobody serves gets its 503
  up to 2 s later than after the first install, where it comes at once, or after 3 s from a page
  without a bridge; a redirect to such a port waits too.
- Main-side wiring: `setupPreviewBridge(handler)` posts the
  `rifty:preview:ready` frame on init, `controllerchange`, and heartbeat;
  teardown posts `rifty:preview:goodbye`. From the first bridge on the page answers
  503 (`No client to serve preview port <port>`) for every request no bridge took,
  counting the bridges of every copy of this or a later version on the page. On the page, serve
  previews only through `setupPreviewBridge` of one `@riftydev/*` version: a preview served
  there by an older copy whose routing version matches the Service Worker's (0.7.0 to
  0.12.0 with a current `sw.js`), or by the page's own `rifty:preview:request` listener,
  gets that 503 unless it replies in the task that delivered the request (synchronously or in
  a microtask); a later reply wins only if it lands before the page's zero-delay timer, which
  nothing guarantees.
- Cross-realm scope statement: ADR-0017.

### A page's own address

A page in a preview frame takes `/preview/<port>` off its URL (ADR-0690). `preview-frames.ts`
knows each client as a page of a port or as the host's: by the document the SW served (one
record in Cache Storage, `rifty-preview-frames`, keeps that over a SW restart), by the URL the
client was created with, and for a navigation without a client (a new
frame or window) by asking the pages, 3 s at most. The host passes the SW by; only while a
program's page is open does the first request of a client it has neither served nor found as it
started (an `about:` frame, a page loaded past it) go through `respondWith(fetch(request))`, so a `fetch` listener of your own in the same Service Worker goes
before `./sw`'s, or before `createPreviewInterceptor` in one you compose.

### Configured preview prefix

Workbench's published `dist/assets/sw.js` can be copied as a static script.
`deployment.previewPrefix` selects a pathname inside the host's SW scope;
default `/preview/` remains. Canonical io helpers own path normalization,
matching and URL generation for HTTP and WebSocket consumers (ADR-0409).

`configurePreviewServiceWorkerUrl(url, prefix?)` appends reserved
`__rifty_preview_prefix` without reserializing the caller's opaque query.
Omission returns the original URL. `previewPrefixFromServiceWorkerUrl(url)`
reads the selected prefix; duplicate or invalid configuration rejects. The
static entry captures its own URL once, passes that prefix to routing and PONG,
and recovers it on a fresh SW realm without a page configuration replay.
Serve the copied asset at its query-bearing URL.

Routing version 7 identified this addressing capability; version 8 adds a
per-SW-instance random `transportErrorToken` on `SW_PONG` (refreshed on demand
across SW idle restarts, omitted for untrusted ADR-0160 preview document
clients) and out-of-band `SerializedResponse.transportError` provenance so
rifty-synthesized 502/503 responses carry a defense-in-depth nonce against
accidental or upstream-HTTP header collisions and stale v7 SWs are refused
during control proof (ADR-0040 routing bump; `SW_FRAME_VERSION` stays `'1'`
because the new frame fields are additive optional; note same-origin preview
documents can still self-sabotage readiness). Optional PONG `previewPrefix` defaults to `/preview/`.
Workbench's transferred-port proof compares actual controller identity,
versions, non-empty `transportErrorToken`, and prefix. Existing owner binding
and HTTP request frames stay unchanged.

### Body-transport / streaming carrier

`packSerializedResponse` decides per-response whether to transfer the
`ReadableStream` body across `postMessage` (Chromium ≥ 89, Firefox ≥ 103,
Safari ≥ 16.4) or drain it into a `Uint8Array` first (older Safari, some
Workers). `canTransferReadableStream()` is the runtime probe; the result is
cached after the first call. The protocol-version stamp is added to the
packed message envelope. If transfer is unavailable, `text/event-stream`
responses throw `NotImplementedError('service-worker.preview.sse-drain-fallback')`
instead of buffering an unending SSE body forever, and leave the server's connection; the bridge catches the throw
and the preview `fetch` resolves to an HTTP 502 carrying that message.

### Owner binding / resolver

`PreviewOwnerBinding` is the strategy that names the client an intercepted
preview fetch should be forwarded to and gates readiness before dispatch.
`FirstWindowOwnerBinding` is the default: a page's own request goes to that page, one
of a preview document to the ready window that named the port; two of them are
ambiguous and get 503. A window that named no port is found by
`FirstWindowOwnerResolver`: prefer `FetchEvent.clientId`, then
fall back to a controlled window with a one-shot `console.warn`. When the first
fallback candidate is not ready, the binding prefers an already-ready window so a
copied top-level preview tab does not steal its own preview request from the
playground shell. See `owner-resolver.ts` and ADR-0031 for the fallback
rationale. `ownsTogether` (optional) says whether two ports are of one project: a redirect
from one to the other then stays in the preview.

Copied top-level preview URLs (`/preview/<port>/` opened outside the playground
shell) may be enumerated by the browser before the playground shell: the binding
prefers a ready playground window.

### Ready-clients registry / handshake

`createReadyClientsRegistry` maintains the per-`clientId` ready/mismatched
state machine used to gate preview fetches. A fetch for a not-yet-ready
client waits in `waitForReady(id, timeoutMs)` until the client posts
`rifty:preview:ready`, the client posts `rifty:preview:goodbye`, the wait
times out, or the client posts a mismatched protocol version (failed
`mark` waiters resolve with `'mismatch'`/`'timeout'`). Default ready timeout
is `DEFAULT_READY_TIMEOUT_MS = 3_000`; on timeout the SW returns
`503 preview-bridge not ready within Nms`.

### `SW_FRAME_VERSION` + `SW_ROUTING_VERSION` on every wire frame

Every frame across `postMessage` between the SW and the controlling page
carries TWO version fields: `frameVersion: string` (set to
`SW_FRAME_VERSION`) and `routingVersion: string` (set to
`SW_ROUTING_VERSION`). Receivers MUST validate both at decode time before
any side effect; mismatch on either contract → 503 ("protocol version
mismatch") and a one-shot `console.warn` per peer that names the drifted
contract.

`SW_FRAME_VERSION` pins wire-frame data shapes (`SwPingFrame`,
`SwPongFrame`, `SwPreviewReadyFrame`, `SwPreviewGoodbyeFrame`, the
`SW_PREVIEW_REQUEST` envelope, `SerializedRequest`, `SerializedResponse`).
Bumping requires: changes to any frame's field set, field type, or
per-field semantics.

`SW_ROUTING_VERSION` pins (a) the addressing scheme exported from
`@riftydev/io/preview-protocol` (`PREVIEW_PREFIX_RE`, `PREVIEW_LOCAL_HOST`,
`synthesizePreviewUrl` return shape / synthesized Host, `parsePreviewPath`), (b) the preview-frame port
context that routes root-relative iframe requests to the same preview port
by iframe `clientId` (kept over a SW restart), the client's creation URL, the page that started a navigation
without a client, or same-origin `/preview/<port>/` request referrer, and
(c) the owner-fallback and owner-scoping rules in the
preview owner bindings, including the ready-window preference for no-clientId fallback.
Bumping requires: changes to the URL regex shape, the `synthesizePreviewUrl`
return shape / synthesized Host, the preview-frame port-context rule, the resolver fallback order, the window
port claim scope, or the mismatch / one-shot-warn dedup key shape.

ADR-0040 is the source-of-truth for the split; ADR-0031 is the
predecessor that established the per-frame contract; ADR-0016 covers
the broader "TS source-of-truth + bundled `sw.js`" decision. ADR-0097 records
the preview-frame root-relative routing contract and the bump to
`SW_ROUTING_VERSION` `'3'`; ADR-0123 records the `'2'` owner-scoped Worker
routing bump; ADR-0125 records the ready-window preference, async owner
resolution, and the clientId sentinel trichotomy.

The protocol does not attempt cross-version compatibility — a version
mismatch between an old page and a fresh SW (or vice-versa) refuses
both ways. The structured mismatch error includes both `(expected,
got)` pairs so a host can distinguish frame-skew from routing-skew.

### Registration helper

`registerServiceWorker(scriptUrl, options)` wraps `navigator.serviceWorker
.register` with `statechange` logging, a configurable timeout for the answer and again for the activation
(default 30 s), and proper rejection on the `redundant` transition. Where `register()` does not answer, an active
service worker of the same script that speaks this protocol version serves on after 5 s; without one it rejects
with a `ServiceWorkerRegistrationTimeoutError`, whose `late` is the answer if it still comes.

## See also

- ADR-0016 — SW source-of-truth in TypeScript.
- ADR-0017 — `@riftydev/net` cross-realm scope and the streaming rewrite that
  unblocks the body-transport upgrades scheduled for M12.
- ADR-0031 — per-frame `version` validation.
- ADR-0036 — preview-protocol addressing primitives live in `@riftydev/io`.
- ADR-0123 — ports are told apart by project (`ownerToken`); its Worker owners
  are gone.
