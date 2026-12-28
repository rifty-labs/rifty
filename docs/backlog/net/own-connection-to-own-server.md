---
area: net
status: draft
title: A request to the project's own server carries CONNECT, an upgrade to any protocol, and what is written behind a handshake
created: 2026-12-27
why: "the other end is the program's own `http.Server`, no browser stands between"
sources: ["PR 1 of msw/nock, comparison of 72 requests on main 90e2fe55bd and Node v24.16.0, 2026-12-27", docs/adr/net/0705-a-request-over-a-socket-of-the-program-s-own-is-written-and-read-by-node-s-client.md]
code: [packages/net/src/http/client.ts, packages/net/src/http/client-request.ts, packages/net/src/http/exchange.ts, packages/net/src/http/socket.ts]
---

## Context

One program: an `http.Server` and requests to it, each over nine ways to connect: no agent; an agent whose
`createConnection` gives `net.connect(options)` (keep-alive too), `net.connect(port, host)`, a socket that has connected, or
`super.createConnection()`; `http.request({ createConnection })` with `net.connect(options)`, `net.connect(port, host)`,
`new net.Socket().connect()`. What is not Node's:

| Request | Node | rifty | Ways |
|---|---|---|---|
| CONNECT `far:443` | `'connect'` `200` | `NotImplementedError` `http.request.method` | 9 |
| `Upgrade: foo`, the server listens to `'upgrade'` | `'upgrade'` at both | `'request'` at the server; over `net.connect` of the program's own `NotImplementedError` `net.Socket.write.upgrade` | 9 |

On a socket of the program's own, what it writes behind a WebSocket handshake before the 101, or after a refusal (`401`,
`Connection: keep-alive`), fails with `net.Socket.write.upgrade`: Node gives it to the socket of that `'upgrade'`.

## Next

Both need a connection that is bytes after its head: `net/http-bytes-between-programs`. An upgrade is the smallest part of it:
`http.Server` lets a client in with bytes, as `net.Server` does (`acceptBytes`, ADR-0707), and `'upgrade'` gets a `net.Socket` over
that pipe. That closes the writes above, any protocol of an upgrade, a client's FIN without a Close frame (`net/ws-bridge-close`),
backpressure (`net/ws-bridge-flow-control`), and frames that arrive with another mask, of `http.request` too. A browser's
`WebSocket` keeps the bridge.
