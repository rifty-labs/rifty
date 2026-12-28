---
area: net
status: draft
title: A request to the project's own server carries CONNECT, an upgrade to any protocol, and a ws handshake over the program's own net.connect
created: 2026-12-27
why: "the other end is the program's own `http.Server`, no browser stands between; both refuse by name"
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
| `ws` handshake | `'upgrade'` `101` | `NotImplementedError` `http.ClientRequest.upgrade` | 6: not without an agent, over `super`, or with `createConnection: net.connect(options)` |
| `Upgrade: foo`, the server listens to `'upgrade'` | `'upgrade'` at both | `'request'` at the server | 9 |

## Next

Both need a connection that is bytes after its head: `net/http-bytes-between-programs`.
