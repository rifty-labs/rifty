---
area: net
status: draft
title: Node's own HTTP client and server over a byte pipe between programs of the project
created: 2026-12-28
why: "CONNECT, trailers and pipelining between programs refuse by name: an exchange carries heads and bodies, not bytes"
sources: ["Choice for `http.request` to the project's own server, 2026-12-28: plain heads and bodies on the present channel were taken, this was not"]
code: [packages/net/src/port-exchange.ts, packages/net/src/cross-realm/loopback.ts, packages/net/src/http/node-messages.ts]
---

## Context

ADR-0705 runs Node's `_http_client.js` and llhttp on a socket of the program's own. The same with `_http_server.js` on
the other end, over the pipe of a raw `net.Server`, would need no list of what a head may say.

Measured in Chromium, median ms of one GET to a server of another process, two loads of the machine (Node: 0.56 / 0.41 a
connection each, 0.17 / 0.07 on a kept one):

| Way, COI | busy | quiet |
|---|---|---|
| the exchange of today | 1.50 | 1.16 |
| bytes, a connection each | 1.57 | 1.33 |
| bytes, one kept connection | 0.75 | 0.46 |

Without COI the measurement did not end: a bare `net.Server` of another process answered no bytes within 40 s.

Differs from Node now, and would not then (review of ADR-0736):

- a request without `Content-Length` or chunks that has begun a body (`write('')`; flushed with `setDefaultHeaders: false` and a method that has one) reaches `'end'` at its server only with the client's `end()`: until then a byte may come, which is a `400`. A turn's wait instead of `end()` makes that `400` a race between processes;
- `destroy()` in an `'information'` listener drops the heads that came with that one;
- `writeContinue(cb)`: in one process the client's `'continue'` comes before `cb`;
- the first request that needs `strict.ts` waits for the file to load: one sent after it on another connection may reach the server before it;
- a request whose only coding is not `chunked` is a `'clientError'` alone: Node tells its `'request'` first;
- of a raw answer: bytes past its end, lines ended by LF alone, what follows a `100` of HTTP/1.0 are not refused; a `101` of HTTP/1.0 is no `'upgrade'`;
- rows `net.connect` refuses by name for its framing are `400` or served.

## Question

What does no-COI lack for bytes between processes, and does a kept connection pay for a second HTTP stack at start?
