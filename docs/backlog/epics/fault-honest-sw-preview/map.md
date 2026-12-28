# Map — fault-honest-sw-preview

Live plan: index, not store. Frontier = open children with `epic:` backlinks.

## Items

1. `service-worker/preview-blocked-host-hang` — **done (I1 closed per 2026-12-24 user ratification)** (`t3/preview-blocked-host-hang`, I1) —
   Hop trace on `a68b13edd` against real Node + Vite 7.3.6 (no `allowedHosts`):
   `HttpServer` → the preview's exchange → `bridgeCrossRealmPreview` → `routePreview`
   already relays Vite's `403` promptly without hanging (the July 2026 PR #112 stall
   is gone after wrapper deletion + HTTP stream backpressure rewrites). Factual probe
   note: in iframe/SW preview, `synthesizePreviewUrl` always uses `localhost:<port>`,
   which Vite allows regardless of `allowedHosts`; Vite's host-check `403` is
   naturally reachable over loopback `http.request` with an explicit disallowed `Host`
   header and reached in iframe preview via BroadcastChannel `Host` fault-injection
   (while non-HTML upstream responses relay byte-verbatim, streamed and without a ceiling
   since ADR-0688, and allowed-host
   `text/html` documents still receive ADR-0189 WebSocket bridge `<script>` injection).
   Two born-layer bugs broke upstream non-2xx iframe delivery: (a) `packages/net/src/http/response.ts`
   left `ServerResponse.statusMessage` at `'OK'` on `writeHead(403, headers)` and
   diverged from Node 24 on `writeHead` overloads/validation/commit semantics;
   (b) `preview-panel-core.ts` warmup and `workbench-browser-owner.ts` readiness
   checked `res.ok`, treating real upstream non-2xx responses (`403`/`404`/`500`/`502`/`503`)
   as a dead route (`false-fallback`) — parking `PreviewPanel` for 90 s without
   navigating the iframe and rejecting `run.ready`. Fixed at both born layers via Node 24
   `ServerResponse.writeHead` parity + out-of-band `transportError` provenance across
   iframe preview transport (`registry.ts` / `preview-port.ts` / `preview-bridge-wiring.ts` /
   `packages/rifty/src/sandbox-service-worker.ts` / `preview-bridge.ts`) + `SW_ROUTING_VERSION = '8'`
   per-SW-instance random `transportErrorToken` on `SW_PONG` (refreshed on demand across
   SW idle restarts via `verifyPreviewUpstreamResponse`, omitted for untrusted ADR-0160
   preview document clients, defense-in-depth against accidental/upstream-HTTP header
   collisions) stamped ONLY on rifty-synthesized `502`/`503` responses in `route-preview.ts`
   (ADR-0265 §Correction).
   **Slice 2 handoff:** `route-preview.ts` (`channel.port1.onmessage`, lines 122–191)
   remains the single unbounded reply-await when no reply arrives (worker kill, page
   close, lost frame). Transport-error provenance is currently scoped to iframe
   preview transport; loopback `http.request` between processes left it and fails with
   Node's socket errors (ADR-0676).
2. `service-worker/preview-dispatch-termination-chokepoint` — a dead or stopped server's requests
   settle since ADR-0688 (the page) and ADR-0676 (loopback `http.request`), and a server that is alive
   and never answers is waited for, as in a browser. Left: the page itself goes with a request of
   another tab under way.
3. **ws-termination** — **done** (I3): WS/HMR sockets error or close under faults, the server's
   death told by its realm's lock (ADR-0189 §5–6), and Vite's own reconnect works
   (`tests/browser-unit/preview-sockets.spec.ts`, `tests/e2e/vite-starter-stock.spec.ts`).
   Left: `net/preview-ws-in-a-worker-by-address`. A page lives on localhost for its
   sockets (ADR-0702), for HTTP not yet: `service-worker/preview-request-origin`.

## Open questions

(none — I1 amendment ratified 2026-12-24; Slices 2 and 3 unblocked)

## Out of scope

- Forced-option retirement itself stays in `net/preview-websocket-bridge` (preset-deglue); this goal only removes its blocker.
