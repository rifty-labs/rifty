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
A peer Close is data. Either receiver can reply later, then see EOF.
A client timing out before a server reply passes 1006 to the server. `server.ts` removes the channel
without waiting for a reply. Both browser clients (`BridgedWebSocket`,
injected script) dispose of it without replying. BroadcastChannel gives no
delivery receipt. Even two live endpoints hit this (`provenance-lie`).
`preview-ws-bridge-termination` tracks preview faults and worker death.

The synthetic echo tells the server it was answered. In the probe
above, retain `peer` without calling `peer.destroy()`. A raw client
that drains the server Close and never replies or ends stays open.
Node closes it when the server's timeout expires. Here it also keeps its
process until it ends or the server's process does; with both ends in one
process, that program never exits (PR #1377: an open client holds its process).

A raw client `end()` without a Close frame signals no FIN to the server.
The server stays pending even with no unread data. See `socket-edges.cjs`
`server/empty` and `server/bytes` after draining (also on 650a7269c).
On 1006 the server gets EOF and remains writable until local end,
like Node's half-open HTTP upgrade. The bridge cannot deliver subsequent
writes to the departed peer.

A socket that fails on a bad frame has sent its Close already: its `destroy()` posts no 1006, and with
both ends in one process the other stays open (review of #1475, vitest). Under no-COI a bin that ends
there costs its Worker.

Same bad-frame path, raw client writing reserved Close code 1006. The socket
reports an error before its write callback reports success. Node 24.16.0
running rifty at both `3a3ec1b70c` and `e961a47551` prints
`1002 → error → write ok → close`. Check sender and peer separately when
changing teardown. The sender's write callback observes transport completion.

```sh
node --import tsx --input-type=module <<'JS'
import { WebSocketClientSocket } from './packages/net/src/http/upgrade-socket.ts';
const s = new WebSocketClientSocket({ cid: 'x', sendBridgeFrame: f => console.log(f.code) });
s.on('error', () => console.log('error')).on('close', () => console.log('close'));
s.write(Buffer.from('88820000000003ee', 'hex'), e => console.log('write', e?.message ?? 'ok'));
JS
```

The generated core's `composeIntoEnd WebSocketUpgradeSocket` calls back
with `null` where Node stays pending. In `g-http-upgrade`, piping a frame
and ending the server socket closes it without peer EOF. The generated
`finished` reports `ERR_STREAM_PREMATURE_CLOSE`. Node observes peer EOF
and succeeds. See the socket matrix and compat HTTP ⚠️.

When a client sends Close and later calls `destroy(err)` on an
unanswered connection, the silent server gets no EOF (also on
650a7269c). A normal ws timeout calls `destroy()` and delivers 1006.

With ws 8.23.0, `allowSynchronousEvents: false`, pause the initiator,
queue two peer messages, call `close(1000, 'bye')`, then resume.
The initiator can finish before resume. Node finishes after resume.
Both deliver both messages and code 1000. With queued messages and
peer termination (1006), the first deferred message can precede socket
`finish` here. Node emits `finish` first.

## Next

Owner net. Distinguish a peer's RFC 6455 Close reply, directional FIN and
abort. Keep reading after local end until peer EOF or destruction. Check
both close initiators, a silent peer through the real ws timeout and destroy
mid-message against Node. Verify channel cleanup and retire the matrix exception.
