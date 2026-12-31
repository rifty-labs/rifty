---
area: net
status: draft
title: "An outside upgrade socket ended for a server that reads nothing keeps the process; on the runner's host one gone without a Close is an error"
created: 2026-12-31
why: a program that `end()`s its outside upgrade socket (`http.request` with `Upgrade`) to a server that reads nothing does not end where Node ends; on the parity runner's Node host a connection gone without a Close gives `error`, which Node does not
user_story: As a developer whose CLI `end()`s an outside `ws` connection, I want it to exit when its work is done, even when the server has stopped reading
sources: ["#2220 fix (2026-12-31): parity on a Node host and Chromium (main and the fix alike) against Node v24.16.0", "C34 fix (2026-12-31): `unref()`, `end()`, `destroy()` hold as Node's; what is left here"]
code: [packages/net/src/http/client-upgrade-file.ts, packages/net/src/http/upgrade-socket.ts, tools/node-parity-runner/cases/http/websocket-outside-hold.test.ts]
---

## Context

`http.request` with `Upgrade` to a host outside the project goes over the browser's `WebSocket`
(`openNativeWebSocketClientUpgrade`); its socket holds the process with its own hold of the realm's keepalive (C34). The
npm `ws` server, a 1 s `unref()`ed timer that tells whether something holds the process:

| program | Node 24.16 | rifty, Chromium | rifty, the parity runner's Node host |
|---|---|---|---|
| `socket.end()`, the server reads nothing (`pause()`) | `upgraded`, `close`, exits at once | `upgraded`, `held`, `close`: exits when the server ends it | as Chromium |
| server `terminate()`s (no Close) | `upgraded`, `close` | as Node | `upgraded`, `error WebSocket connection failed`, `close` |

1. **`end()` is a Close.** Node sends a FIN, which a paused npm `ws` server still answers (its `'end'`
   ends the socket). The browser's `WebSocket` has no FIN: `end()` before a Close closes it, and that Close
   is data a server that reads nothing does not answer. The socket holds until the server does.
2. **Only the runner's Node host: a connection gone without a Close is an error.** undici fires `error`
   before `close` (1006), and `onError` destroys the socket with `WebSocket connection failed`. Chromium
   fires `close` alone for a socket that was open.

Declared in parity `http/websocket-outside-hold` (the row with `declared:`): it reds once fixed.

## Next

1: what a browser's `WebSocket` gives is the server's answer or its end; to be measured whether a
server that reads nothing is a case beyond a test's. 2: the 1006 `close` after `error`: end the socket as
a peer's EOF, not a destroy with an error — what Node gives for a reset (`ECONNRESET`) is to be measured.
