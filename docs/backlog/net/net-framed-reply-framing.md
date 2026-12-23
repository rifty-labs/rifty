---
area: net
status: draft
title: A raw HTTP reply is not read by its own framing
created: 2026-11-17
why: a guest `net.createServer` that writes a whole reply and does not end the socket never answers, and a chunked reply arrives with its chunk framing in the body; Node's client reads `Content-Length` and chunks
sources: [docs/adr/net/0017-net-scope-and-streaming-rewrite.md, "PR #1027 review, 2026-12-23"]
code: [packages/net/src/net.ts]
---

## Context

`framedReply` takes what the program wrote until the socket ended or was destroyed, splits it at the
first blank line and hands the rest over as the body. The same path serves raw replies on an
`http.Server` connection (ADR-0631). Bytes, latin1 headers and repeated headers arrive as in Node
since PR #1027.

Run `pnpm exec tsx docs/backlog/net/reference/framed-reply.mjs`, Node v24.16.0:

| mode | Node | rifty |
|---|---|---|
| complete `Content-Length`, no end | 6f6b | pending at 500 ms |
| complete `Content-Length`, destroy instead of end | 6f6b | ECONNRESET |

`Transfer-Encoding: chunked` with `3\r\nbad\r\n0\r\n\r\n`: Node `bad`; rifty the framing too. A status
outside 200-599 fails the exchange with `ECONNRESET`; Node passes 700.

## Question

Read the reply with an HTTP response parser rifty already carries, or by hand?
