---
area: net
status: draft
title: "The global `WebSocket` to an address outside skips a program's own `net.Socket.prototype.connect`"
created: 2026-12-28
why: a program that puts its own `connect` in place to mock or count connections does not see a global WebSocket to an outside host; Node connects it there
user_story: As a developer who mocks sockets with my own `connect`, I want `new WebSocket('wss://api.example.com')` to reach the mock, but today the browser dials the real host
sources: ["measured against Node v24.16.0, 2026-12-28"]
code: [packages/runtime-js/src/builtins/host-async-keepalive.ts, packages/net/src/http/client.ts, packages/runtime-js/src/node-http-parser/connect.ts]
---

## Context

To a server of the project it does go there (parity `net/global-websocket-connect-replaced`). Outside, the
socket is the browser's own class, chosen in the constructor, before a `connect` can say whether it takes
the address. `fetch` asks first (`exchangeOver`), being asynchronous. msw's `ws.link` replaces the global
class and is not hit.

## Next

While a `connect` is replaced: undici's class for any address, dialled through the program's request
(`ownRequest`), `wss:` over `node:https`. Let through, it is `openNativeWebSocketClientUpgrade`'s, with its
limits on headers.
