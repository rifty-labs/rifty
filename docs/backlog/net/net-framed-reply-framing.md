---
area: net
status: draft
title: A raw HTTP reply reaches its client only when its socket ends; the preview and `fetch` get its framing
created: 2026-11-17
why: a guest `net.createServer` that writes a whole reply and leaves its socket open is never heard; Node's client reads it by the reply's head. The socket has no `setTimeout`
sources: [docs/adr/net/0017-net-scope-and-streaming-rewrite.md, "PR #1027 review, 2026-12-23"]
code: [packages/net/src/net.ts]
---

## Context

`framedReply` takes what the program wrote until its socket ended, splits it at the first blank line and
hands the rest over as the body. `server.close()` waits for no such connection: nothing says whether one
left open still owes bytes. Bytes, latin1 headers and repeated headers arrive as in Node since PR #1027.
Raw replies on an `http.Server` connection are parsed (`reply.ts`, ADR-0637), and since ADR-0736 those to a program's
`http.request`: `1xx` heads as they come, the rest when the socket ends.

`pnpm exec tsx docs/backlog/net/reference/framed-reply.mjs`, Node v24.16.0, 2026-12-23:

| the server | Node | rifty |
|---|---|---|
| writes the reply and ends | the body | the body |
| writes it by its `Content-Length`, leaves the socket open | the body | no answer; as on main before |
| writes it, destroys the socket | the body | `fetch` and the preview: `ECONNRESET` |
| `Transfer-Encoding: chunked`, `3\r\nbad\r\n0\r\n\r\n` | `bad` | `fetch` and the preview: the framing too |
| `100`/`103` before the reply | passes | `fetch`: `RangeError`, the preview: 502 |
| calls `socket.setTimeout(100, …)` on the socket of an `http.get` | the timeout | `TypeError: … is not a function` |

Since `t3/http-server-reads-bytes` an `http.Server` reads a socket that a `net.Server` hands on (a port of two
protocols), but only of a client that is bytes (`net.connect`, undici). Of `http.request`, `fetch` and a page the `net.Server`
has this framed connection, and `emit('connection')` with it throws `http.Server.connection`: a kept connection never ends, so
no answer would come.

## Next

One client over the bytes for all of them: the request written into the `net.Server`'s socket and the reply read off it by
Node's own client (`http-parser.wasm`, ADR-0705), as a page's request to a TLS server of the project needs too.


The parser an `http.Server` connection has (`reply.ts`), with this table as its rows. PR #1027 wrote a check "is the reply whole by its head" and
took it out again. It was wrong three times in review: it cut a body that held `0\r\n\r\n`, hung on a last
chunk in two writes, and took `foo:chunked` for `chunked`. Acceptance: compare with Node's client over
head × body × where the writes split, and event order (`'finish'` before `'end'`) on the socket.
