# Map — fault-honest-sw-preview

Live plan: index, not store. Frontier = open children with `epic:` backlinks.

## Items

1. `service-worker/preview-blocked-host-hang` — **implementation done — I1 premise rewording pending user decision** (`t3/preview-blocked-host-hang`, I1) —
   Hop trace on `a68b13edd` against real Node + Vite 7.3.6 (no `allowedHosts`):
   `HttpServer` → `serveCrossRealmPreview` → `bridgeCrossRealmPreview` → `routePreview`
   already relays Vite's `403` promptly without hanging (the July 2026 PR #112 stall
   is gone after wrapper deletion + HTTP stream backpressure rewrites). Factual probe
   note: in iframe/SW preview, `synthesizePreviewUrl` always uses `localhost:<port>`,
   which Vite allows regardless of `allowedHosts`; Vite's host-check `403` is
   naturally reachable over loopback `http.request` with an explicit disallowed `Host`
   header and reached in iframe preview via BroadcastChannel `Host` fault-injection
   (while finite non-HTML upstream responses relay byte-verbatim — existing ADR-0048
   SSE refusal and unbounded-body drain ceilings remain unchanged, and allowed-host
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
   preview transport; `dispatchCrossRealmLoopback`'s synthetic 502/503 branches
   (`packages/net/src/cross-realm/preview-port.ts:944,985,991`) are replaced by
   Node-shaped socket errors in Slice 2.
2. `service-worker/preview-dispatch-termination-chokepoint` — **termination-chokepoint** —
   settle on every terminal event (I2, I4, I5); ONE chokepoint, parity-first
   synthesized page only when no response exists; covers loopback
   `http.request` (replacing `dispatchCrossRealmLoopback` synthetic 502/503s with
   Node-shaped socket errors). Unblocked by Slice 1 hop evidence.
3. `net/preview-ws-bridge-termination` — **ws-termination** — WS/HMR sockets
   error/close under faults and vite's own reconnect UX works (I3); reuses the
   chokepoint's terminal-event reporting where the broker overlaps.

## Open questions

- I1 premise rewording pending user decision (`goal.md:22,37` — `synthesizePreviewUrl` uses `localhost:<port>`, which Vite allows naturally without `allowedHosts`).

## Out of scope

- Forced-option retirement itself stays in `net/preview-websocket-bridge` (preset-deglue); this goal only removes its blocker.
