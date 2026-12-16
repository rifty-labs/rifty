---
area: net
status: draft
title: A paused WebSocket bridge reader does not slow its sender
created: 2026-12-16
why: Long pauses let unread frames grow without bound, even when a sender respects write backpressure
sources: [docs/adr/net/0151-http-websocket-upgrade-over-bridge.md, docs/public/compat/http.md, tests/integration/socket-stream.fault.test.ts]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/ws/bridge.ts]
---

## Context

BroadcastChannel has no delivery receipt. The bridge has no flow control.
Pausing either upgrade socket queues frames on the reader. The peer keeps
sending. Resume drains accepted data before peer EOF, including code 1006.
Local destroy preserves unread bytes while the socket is retained, as in
Node v24.16.0. See the local destroy rows in the same test.

`pnpm exec vitest run tests/integration/socket-stream.fault.test.ts -t "long pause"`
feeds 130 binary messages of 1024 bytes to the paused server. Measured on
836d42b5e with Node v24.16.0: 134160 unread bytes (8 framing bytes per
message), readable high-water mark 65536. The mark is not a byte limit.
The bridge sender gets no pause or drain signal (`unbounded-read`).

## Next

Owner net. Trigger: a slow receiver on a long-lived bridge. Compare a
pause across many writes and teardown mid-pause with real ws on Node.
Keep normal pauses lossless. No overflow cutoff.
