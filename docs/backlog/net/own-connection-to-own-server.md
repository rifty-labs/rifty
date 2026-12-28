---
area: net
status: draft
title: A request to the project's own server carries what Node's does - Expect, a body on GET, CONNECT, a dotted path, ws over the program's own net.connect
created: 2026-12-27
why: "the other end is the program's own `http.Server`, no browser stands between; `Expect` never ends, a body on GET fails with the browser's `TypeError`, `/a/../b` arrives as `/b`"
sources: ["PR 1 of msw/nock, comparison of 72 requests on main 90e2fe55bd and Node v24.16.0, 2026-12-27", docs/adr/net/0705-a-request-over-a-socket-of-the-program-s-own-is-written-and-read-by-node-s-client.md]
code: [packages/net/src/http/client.ts, packages/net/src/http/client-request.ts, packages/net/src/http/exchange.ts, packages/net/src/http/socket.ts]
---

## Context

One program: an `http.Server` and requests to it, each over nine ways to connect: no agent; an agent whose
`createConnection` gives `net.connect(options)` (keep-alive too), `net.connect(port, host)`, a socket that has connected, or
`super.createConnection()`; `http.request({ createConnection })` with `net.connect(options)`, `net.connect(port, host)`,
`new net.Socket().connect()`. GET and POST are as in Node on all nine. The rest, 51 of 72 lines:

| Request | Node | rifty | Ways |
|---|---|---|---|
| GET, `Content-Length`, `end('body')` | `200`, the server reads the body | `TypeError: Request with GET method cannot have a body` | 9 |
| GET, `write()`, no length | `400` | the same `TypeError` | 9 |
| POST with `Expect: 100-continue`, body on `'continue'` | `'continue'`, `200` | no `'continue'`, never ends | 9 |
| path `/a/../b` | `/a/../b` | `/b` | 9 |
| CONNECT `far:443` | `'connect'` `200` | `NotImplementedError` `http.request.path` | 9 |
| `ws` handshake | `'upgrade'` `101` | `NotImplementedError` `http.ClientRequest.upgrade` | 6: not without an agent, over `super`, or with `createConnection: net.connect(options)` |

## Next

First step of the PR for msw 3 and nock 15: there an intercepted request of the platform's own socket takes the same route.
Outside the project all six stay the browser's limits.
