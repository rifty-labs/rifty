---
area: net
status: draft
title: "An outside upgrade socket keeps the process after `end()`, and after `unref()` of a `net.Socket` opened without the request's options, until the server closes it; on the runner's host one gone without a Close is an error"
created: 2026-12-31
why: a program that `end()`s its outside upgrade socket (`http.request` with `Upgrade`) does not end where Node ends, nor one that `unref()`s a `net.Socket` it opened without the request's options; on the parity runner's Node host a connection gone without a Close gives `error`, which Node does not
user_story: As a developer whose CLI `end()`s an outside `ws` connection, I want it to exit when its work is done, but today it waits until the server closes the socket
sources: ["#2220 fix (2026-12-31): parity on a Node host and Chromium (main and the fix alike) against Node v24.16.0", "C34 fix (#2251): `unref()` and `destroy()` hold as Node's over a connection rifty opens by the request's options; the rest is here", "#2251 review, 2027-01-01: Chromium 148.0.7778.96, `WebSocket` and `WebSocketStream` after `close()`"]
code: [packages/net/src/http/client-upgrade-file.ts, packages/net/src/http/upgrade-socket.ts, packages/net/src/http/wire.ts, packages/net/src/http/socket.ts, tools/node-parity-runner/cases/http/websocket-outside-hold.test.ts, tools/node-parity-runner/cases/http/websocket-outside-hold-programs.ts]
---

## Context

`http.request` with `Upgrade` to a host outside the project goes over the browser's `WebSocket`
(`openNativeWebSocketClientUpgrade`); its socket holds the process with its own hold of the realm's keepalive (C34). The
npm `ws` server, a 1 s `unref()`ed timer that tells whether something holds the process:

| program | Node 24.16 | rifty, Chromium | rifty, the parity runner's Node host |
|---|---|---|---|
| `socket.end()` | `upgraded`, `close`, exits at once | `upgraded`, `held`, `close`: exits when the server ends it | as Chromium |
| `socket.unref()` over `createConnection: () => net.connect(port, host)`, or after a handshake written on `net.connect()` | `upgraded`, exits at once | `upgraded`, `held`: exits when the server ends it | as Chromium |
| `socket.unref()`, the server's Close right behind the 101 | `upgraded`, exits at once (40 of 40) | `upgraded`, `close`, exits (4 of 4; as before C34) | as Chromium (4 of 4) |
| server `terminate()`s (no Close) | `upgraded`, `close` | as Node | `upgraded`, `error WebSocket connection failed`, `close` |

1. **`end()` sends nothing.** Node sends a FIN, a half-close: the server hears it, what it still sends is read to its
   end. The platform's `WebSocket` has no half-close: `close()` drops every message that arrives after it, and
   so does `WebSocketStream` (Chromium 148: an echo's answer, and 2 MiB under way, lost in both). Closing it at `end()`
   let the process go and lost the server's answer without a word (#2251, its first form); so the socket stays
   open, all is read as in Node, and the process waits for the server.
2. **Only the runner's Node host: a connection gone without a Close is an error.** undici fires `error`
   before `close` (1006), and `onError` destroys the socket with `WebSocket connection failed`. Chromium
   fires `close` alone for a socket that was open.
3. **`unref()` of a `net.Socket` the program opened without the request's options** (`createConnection: net.connect`, which
   takes them, as the npm `ws` client does, is Node's) turns that socket's hold alone (`socket.ts` `#hold`);
   the upgrade under it (`wire.ts` `#tunnel`) keeps its own, which nothing turns. `destroy()` reaches both. As before C34; not
   pinned by a test.
4. **A Close already there is still read after `unref()`**: the last turns before rifty's process ends deliver it, Node's process
   is gone by then. Nothing is lost or held; not pinned by a test.

Declared: 1 in `websocket-outside-hold-programs.ts` (`noFin`: parity `http/websocket-outside-hold-faults`, browser-unit
`outside-upgrade-socket-hold`) and in parity `http/websocket-outside-hold`, which has 2 too. Each reds once fixed.

## Next

1: only a platform with a half-close, or a server of the project's own between the two, gives Node's `end()`. 2: the 1006
`close` after `error`: end the socket as a peer's EOF, not a destroy with an error; what Node gives for a reset
(`ECONNRESET`) is to be measured. 3: the tunnel's hold follows the outer socket's `ref()`/`unref()`; the same tunnel carries
the upgrades to servers of the project, whose rows come with it.
