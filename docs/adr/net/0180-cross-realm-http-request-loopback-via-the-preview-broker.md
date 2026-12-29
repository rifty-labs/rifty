# ADR 0180: Cross-realm http.request loopback via the preview broker

Status: Accepted (D1–D3's wire superseded by ADR-0676)
Date: 2026-06

> TL;DR: in-sandbox `http.request`/`get` to a loopback port with no LOCAL handler probes the per-port preview `BroadcastChannel`; a realm that owns the port emits an `accept` frame and serves the reply (streaming via ADR-0048 v2); no realm holding the port → Node-shaped `ECONNREFUSED`. Kernel port-table rejected.

## Context

The port registry is realm-local (`packages/net/src/registry.ts` — a per-Worker `Map<number, PortHandler>`). `routeClientRequest` (`packages/net/src/http/server.ts`) resolves a loopback target against THAT realm's registry only; a miss returns `{ kind: 'refused' }` → fail-fast `ECONNREFUSED` (errno -111, `connect`). So a server-to-server `http.request('http://localhost:3001')` from one supervised-child node process (ADR-0150) cannot reach a server listening in a sibling child realm, even though the port is live there.

The page↔worker preview bridge already crosses realms for the SAME ports: ADR-0043/0048 `bridgeCrossRealmPreview`/`serveCrossRealmPreview` route over a per-port `BroadcastChannel` (`previewPortChannelUrl(port)`), and every served `node <file>` program already registers `serveCrossRealmPreview(port, dispatchToPort)` for each listened port (`apps/playground/src/workers/node-entry-bootstrap.ts:180`). The SERVER side of the cross-realm hop therefore already exists for arbitrary node servers; only the in-sandbox CLIENT side is missing.

## Decision

### D1 — Broker (Option A), not a kernel port-table

The client's `{ kind: 'refused' }` branch routes the request through `bridgeCrossRealmPreview(port, request)` over the existing per-port `BroadcastChannel` before deciding `ECONNREFUSED`. Reuses ADR-0043/0048 transport + frames verbatim; the client path stays inside `@riftydev/net` (`http/server.ts` → `cross-realm/preview-port.ts`, same package — no layering break).

REJECTED — kernel process-spawn-time port table (registries become views): adds a sync RPC on every `listen()`/`request()`, cannot pre-populate ephemeral `listen(0)` ports (allocated after spawn), and leaks cross-PID port visibility. The broker needs none of this and reuses shipped machinery.

### D2 — Ownership `accept` handshake separates no-listener from slow-app

A pure timeout cannot distinguish "no realm owns this port" (must be `ECONNREFUSED`) from "a real handler is slow to first byte". So the request frame doubles as an ownership probe: a realm receiving a request for a port IT owns emits an additive `accept` frame (carrying `PREVIEW_PORT_FRAME_VERSION`, ADR-0031) IMMEDIATELY, before running the handler. The client arms the ADR-0048 no-progress timer on `accept` and then waits for the (possibly slow) reply. No `accept` within a bounded probe window → Node-shaped `ECONNREFUSED`. This is the only new wire element; reply delivery is unchanged ADR-0048.

> Amended 2026-12-23 (PR #1027). The window alone refused a live server whose thread was busy for longer (Node: the kernel accepts, the client waits). A realm that serves a port holds the Web Lock `rifty:port:<n>`; the client asks for it (`ifAvailable`) before it posts its frame.
> - Not held: the window stays, for a realm whose lock is still being granted, then `ECONNREFUSED`.
> - Held, no `accept` in a window: it asks again, every window. Freed → `read ECONNRESET`, as from a closed backlog. Still held → a `probe` frame: a holder that has the request accepts it first, the port's next holder never saw it and says `unseen` → `ECONNRESET`.
>
> Rejected: refusing at once where nobody holds it (a client told of the port before the grant would be refused); a longer window (still a clock); waiting for the lock (a pending request per exchange, and two threads of Node 24.16 with pending requests wake each other without end); `locks.query()` (Node 24.16 lists the caller's thread only). Proof: parity `http/server-busy`, e2e `cross-realm-http-loopback`.
>
> Limits. A Web Lock is freed in a microtask: a server that calls `close()` and keeps its thread in the same turn counts as busy until that turn ends, then the client gets `ECONNRESET` (Node: `ECONNREFUSED` at once). Lock and channel are one origin's, not one tab's (`net/ports-shared-by-tabs`).

> Amended 2026-12-28. The window is gone: there is nothing to wait for, the lock names the holder. Not held → `ECONNREFUSED` at once (it took 503–529 ms, so mongoose with `serverSelectionTimeoutMS: 500` told of a timeout). Not held is asked **twice**: a client told of the port in the turn of its `listen(port)` or `listen(0)` can have its question at the browser before the server's request, which goes by another pipe. Measured, a server that tells of its port in the turn it asks for the lock, 0–48 other Workers computing:
>
> | Server | First question too early, Chromium 148 | Chromium 108 | Second |
> |---|---|---|---|
> | a process that had locks before | 49 691 | 44 357 | 0 |
> | a new process, its realm's lock granted before | 8 218 | 3 688 | 0 |
> | a new process, the port its first lock | 5 527 | 4 991 | 18–45 % too early, up to the 29th |
>
> An observation, not a promise of the specification. It stops being true where a port is the first lock of its process: Chromium sends a worker's first request once the thread is free. So every host waits for `realmHeld` before a program runs. `'listening'` of `listen(port)` comes after the grant: there the specification does promise it.
>
> Rejected: `'listening'` of `listen(0)` after the grant too (closes that case by the specification, not the one of the same turn; nothing measured asks for it); holding back what a process sends until its locks are granted. Proof: `no-coi-port-refused.spec.ts`, `port-holder.fault.test.ts`.

### D3 — Streaming reuses ADR-0048 v2

Cross-realm replies stream via `reply-stream-*` (SSE/NDJSON/chunked service-to-service); null/finite bodies take the buffered `reply` fast path. (User boundary: streaming in-scope.) No new streaming mechanism.

### D4 — http: loopback only

Cross-realm applies only to `http:` loopback hosts (`isLoopbackHost`). Non-loopback stays host `fetch()` egress; `https:` has no in-browser server (`https.createServer` throws, ADR-0010/0181), so there is no cross-realm https loopback target. The LOCAL registry is still consulted first (`getHandler(port)` → `kind: 'local'`); the broker fires only on a local miss.

### D5 — Cross-realm bind conflicts out of scope

Two realms can still bind the same port (separate registries) — a pre-existing divergence from Node's cross-process `EADDRINUSE`. With the broker, a client reaching a port owned by ≥2 REMOTE realms gets first-acker-wins (local always wins when present). Faithful cross-realm `EADDRINUSE` at `listen()` is a distinct concern, tracked in `docs/backlog/net/cross-realm-listen-eaddrinuse.md`. This ADR does not change bind semantics.

## Consequences

- Service-to-service `http.request`/`get` across realms works, streaming included — closes the loopback gap for multi-process node apps.
- One extra round-trip (`accept`) on the FIRST cross-realm hop; the no-listener case costs two questions for a lock (D2, amended).
- The double-bind ambiguity (D5) survives until the `EADDRINUSE` follow-up; documented, not hidden.
- `accept` is additive under `PREVIEW_PORT_FRAME_VERSION`; a pre-0180 peer never emits it, so an old server is simply unreachable cross-realm (→ `ECONNREFUSED`) rather than mis-answered — degrade-per-peer (ADR-0031).

## References

- ADR-0043 (cross-realm preview bridge), ADR-0048 (streaming wire-frame), ADR-0147 (default cross-realm WS bridge), ADR-0017 (net scope), ADR-0150 (supervised child processes), ADR-0031 (per-frame versioning).
- `packages/net/src/http/server.ts` (`routeClientRequest`), `packages/net/src/cross-realm/preview-port.ts`, `apps/playground/src/workers/node-entry-bootstrap.ts`.
