# Map — fault-honest-sw-preview

Live plan: index, not store. Frontier = open children with `epic:` backlinks.

## Items

1. ~~`service-worker/preview-blocked-host-hang`~~ — **done** (`t3/preview-blocked-host-hang`, I1) —
   Hop trace on `a68b13edd` against real Node + Vite 7.3.6 (no `allowedHosts`):
   `HttpServer` → `serveCrossRealmPreview` → `bridgeCrossRealmPreview` → `routePreview`
   already relays Vite's `403` in ~7–34 ms (the July 2026 PR #112 stall is gone after
   wrapper deletion + HTTP stream backpressure rewrites). Two born-layer bugs broke
   verbatim iframe delivery: (a) `packages/net/src/http/response.ts` left
   `ServerResponse.statusMessage` at `'OK'` on `writeHead(403, headers)` instead of
   Node's `STATUS_CODES[403]` (`'Forbidden'`); (b) `preview-panel-core.ts` warmup and
   `workbench-browser-owner.ts` readiness checked `res.ok`, treating Vite's real `403`
   as a dead route (`false-fallback`) — parking `PreviewPanel` for 90 s without ever
   navigating the iframe and rejecting `run.ready`. Fixed at both born layers via Node
   `statusMessage` parity + `x-rifty-preview-error` transport-error provenance on
   rifty-synthesized `502`/`503`s (`route-preview.ts`, `preview-bridge.ts`,
   `preview-port.ts`, `registry.ts`) + `isPreviewUpstreamResponse()`.
   **Slice 2 handoff:** `route-preview.ts` (`channel.port1.onmessage`) remains the
   single unbounded reply-await when no reply arrives (worker kill, page close, lost
   frame), and `x-rifty-preview-error` separates synthesized transport errors from
   real upstream responses.
2. `service-worker/preview-dispatch-termination-chokepoint` — **termination-chokepoint** —
   settle on every terminal event (I2, I4, I5); ONE chokepoint, parity-first
   synthesized page only when no response exists; covers loopback
   `http.request`. Unblocked by Slice 1 hop evidence.
3. `net/preview-ws-bridge-termination` — **ws-termination** — WS/HMR sockets
   error/close under faults and vite's own reconnect UX works (I3); reuses the
   chokepoint's terminal-event reporting where the broker overlaps.

## Open questions

(none — all three slices are specifiable)

## Out of scope

- Forced-option retirement itself stays in `net/preview-websocket-bridge` (preset-deglue); this goal only removes its blocker.
