---
area: net
status: draft
title: A request to the project's own server carries what Node's does - Expect, a body on GET, CONNECT, a dotted path
created: 2026-12-27
why: "the other end is the program's own `http.Server`, no browser stands between; `Expect` never ends, a body on GET fails with the browser's `TypeError`, `/a/../b` arrives as `/b`"
sources: ["PR 1 of msw/nock, comparison of 72 requests on main 90e2fe55bd and Node v24.16.0, 2026-12-27", docs/adr/net/0705-a-request-over-a-socket-of-the-program-s-own-is-written-and-read-by-node-s-client.md]
code: [packages/net/src/http/client.ts, packages/net/src/http/client-request.ts, packages/net/src/http/exchange.ts, packages/net/src/http/socket.ts]
---

## Context

One program: an `http.Server` and requests to it, each over nine ways to connect: no agent; an agent whose
`createConnection` gives `net.connect(options)` (keep-alive too), `net.connect(port, host)`, a socket that has connected, or
`super.createConnection()`; `http.request({ createConnection })` with `net.connect(options)`, `net.connect(port, host)`,
`new net.Socket().connect()`. GET, POST and a `ws` handshake are as in Node on all nine. The rest, 45 of 72 lines:

| Request | Node | rifty | Ways |
|---|---|---|---|
| GET, `Content-Length`, `end('body')` | `200`, the server reads the body | `TypeError: Request with GET method cannot have a body` | 9 |
| GET, `write()`, no length | `400` | the same `TypeError` | 9 |
| POST with `Expect: 100-continue`, body on `'continue'` | `'continue'`, `200` | no `'continue'`, never ends | 9 |
| path `/a/../b` | `/a/../b` | `/b` | 9 |
| CONNECT `far:443` | `'connect'` `200` | `NotImplementedError` `http.request.path` | 9 |

A socket of the program's own closed in its `'connect'` listener: Node's request emits `'finish'` before `ECONNRESET`, rifty's does not.

On a socket of the program's own, what it writes behind a WebSocket handshake before the 101, or after a refusal (`401`,
`Connection: keep-alive`), fails with `net.Socket.write.upgrade`: Node gives it to the socket of that `'upgrade'`.

## Next

`http.Server` lets a client in with bytes, as `net.Server` does (`acceptBytes`, ADR-0707). An upgrade first: `'upgrade'` gets a
`net.Socket` over that pipe. That closes the writes above, a client's FIN without a Close frame (`net/ws-bridge-close`), backpressure
(`net/ws-bridge-flow-control`), and frames that arrive with another mask, of `http.request` too. A browser's `WebSocket` keeps the bridge.
 With a mock loaded (ADR-0709) the same five refuse by name
(`net.Socket.write.<feature>`). Outside the project they stay the browser's limits.
