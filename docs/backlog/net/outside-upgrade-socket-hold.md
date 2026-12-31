---
area: net
status: draft
title: "An outside upgrade socket: `unref()` keeps the process, a server gone without a Close is an `error`"
created: 2026-12-31
why: a program that `unref()`s its outside WebSocket (`ws` client, `http.request` with `Upgrade`) does not end where Node ends; a dropped connection reads as an error Node does not raise
user_story: As a developer whose CLI keeps an outside `ws` connection `unref()`ed, I want it to exit when its work is done, but today it waits until the server closes the socket
sources: ["#2220 fix (2026-12-31): parity on a Node host against Node v24.16.0", "no-coi-ws-between-processes.md: the same missing LoopHandle seen from a shared realm"]
code: [packages/net/src/http/client-upgrade-file.ts, packages/runtime-js/src/builtins/host-async-keepalive.ts, packages/io/src/util/host-web-socket.ts, tools/node-parity-runner/src/run-in-rifty.ts, tools/node-parity-runner/cases/http/websocket-outside-hold.test.ts]
---

## Context

`http.request` with `Upgrade` to a host outside the project goes over the browser's `WebSocket`
(`openNativeWebSocketClientUpgrade`). Measured with the npm `ws` server, which holds the connection
3 s, and a 300 ms `unref()`ed timer that tells whether something holds the process:

| program | Node 24.16 | rifty, Node host |
|---|---|---|
| `socket.unref()` | `upgraded`, exits at once | `upgraded`, `held`, `close`: exits when the server ends it |
| server `terminate()`s (no Close) | `upgraded`, `close` | `upgraded`, `error WebSocket connection failed`, `close` |

1. **`unref()` does nothing.** The `WebSocketClientSocket` is made without a `LoopHandle`
   (`client-upgrade-file.ts`, `new WebSocketClientSocket({ cid, sendBridgeFrame })`); the process is held by
   the realm's `WebSocket` wrapper (`installWebSocketKeepalive`), which the socket's `unref()` does not reach.
   The port path (`openWebSocketClientUpgrade`) has its handle.
2. **A connection gone without a Close is an error.** The browser fires `error` before `close` (1006);
   `onError` destroys the socket with `WebSocket connection failed`. Node's socket gets its end: `close`
   only.

Declared in parity `http/websocket-outside-hold` (rows `upgrade, unref()` and `upgrade, the server
gone without a Close`, `declared:`): each reds once fixed.

## Next

The native path holds the loop with its own `LoopHandle` (`ref`/`unref`/`end` as the port path) and
takes the realm's `WebSocket` without the wrapper's hold, so the two do not count twice. On a Node host
the parity runner's in-realm drain then needs `hasRef: portsHoldLoop`, as the product's Workers pass
(`no-coi-program-core.ts`, `node-entry-main.ts`). The 1006 `close` after `error`: end the socket as a
peer's EOF, not a destroy with an error — what Node gives for a reset (`ECONNRESET`) is to be measured.
