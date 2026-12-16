---
area: net
status: draft
title: The WebSocket bridge reports a clean server close without a peer reply
created: 2026-12-16
why: A ws server sees code 1000 for a peer that never answers, and stream composition completes while Node still awaits the peer
sources: [docs/backlog/net/reference/ws-unanswered-close.mjs, docs/adr/net/0151-http-websocket-upgrade-over-bridge.md, docs/public/compat/http.md]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/http/server.ts, packages/net/src/ws/bridge.ts, packages/net/src/ws/browser-client-script.ts]
---

## Context

Run `pnpm exec tsx docs/backlog/net/reference/ws-unanswered-close.mjs`. A real
`ws` server calls `close(1000, 'bye')` with a 250 ms close timeout. An
`http.request` upgrade peer reads the frame and sends nothing back.

```
v24.16.0 8.23.0
node 50ms readable true close code 1006
rifty 50ms readable false close code 1000
```

The server's `handleServerFrame(0x8)` echoes its own Close as peer data and
destroys the socket. `WebSocketUpgradeSocket.end()` destroys both halves.
`WebSocketClientSocket._receiveBridgeClose` closes immediately and
`server.ts` removes the channel. Both browser clients (`BridgedWebSocket`,
injected script) dispose of it without replying. BroadcastChannel gives no
delivery receipt. Even two live endpoints hit this (`provenance-lie`).
`preview-ws-bridge-termination` tracks preview faults and worker death.

The generated core's `composeIntoEnd WebSocketUpgradeSocket` calls back
with `null` where Node stays pending. The hand-written core refuses composition
with `ERR_INVALID_ARG_TYPE`. See the socket matrix and compat HTTP ⚠️.

## Next

Owner net. Distinguish a peer's RFC 6455 Close reply, directional FIN and
abort. Keep reading after local end until peer EOF or destruction. Check
both close initiators, a silent peer through the real ws timeout and destroy
mid-message against Node. Verify channel cleanup and retire the matrix exception.
