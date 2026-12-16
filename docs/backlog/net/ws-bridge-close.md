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

The server's `handleServerFrame(0x8)` echoes its own Close as peer data
and pushes EOF. Server socket end can destroy both halves before peer EOF.
The client queues Close behind unread data. `server.ts` removes the channel
without waiting for a reply. Both browser clients (`BridgedWebSocket`,
injected script) dispose of it without replying. BroadcastChannel gives no
delivery receipt. Even two live endpoints hit this (`provenance-lie`).
`preview-ws-bridge-termination` tracks preview faults and worker death.

On 650a7269c and the generated core, a raw server that synchronously
writes a Close in its first `data` handler for a peer Close gets a second
Close from the synthetic echo. Real ws emits one close event.

The generated core's `composeIntoEnd WebSocketUpgradeSocket` calls back
with `null` where Node stays pending. In `g-http-upgrade`, piping a frame
and ending the server socket closes it without peer EOF. The generated
`finished` reports `ERR_STREAM_PREMATURE_CLOSE`. Node observes peer EOF
and succeeds. See the socket matrix and compat HTTP ⚠️.

## Next

Owner net. Distinguish a peer's RFC 6455 Close reply, directional FIN and
abort. Keep reading after local end until peer EOF or destruction. Check
both close initiators, a silent peer through the real ws timeout and destroy
mid-message against Node. Verify channel cleanup and retire the matrix exception.
