---
area: net
status: draft
title: A chunked raw HTTP reply keeps its chunk framing
created: 2026-11-17
why: a guest `net.createServer` that writes a chunked reply reaches its client with the chunk framing in the body; Node's client reads the chunks
sources: [docs/adr/net/0017-net-scope-and-streaming-rewrite.md, "PR #1027 review, 2026-12-23"]
code: [packages/net/src/net.ts]
---

## Context

`framedReply` takes what the program wrote until the reply was whole by its head (`wholeReply`) or the
socket ended or was destroyed, splits it at the first blank line and hands the rest over as the body.
So a reply reaches its client in one piece, not as it is written. The same path serves raw replies on
an `http.Server` connection (ADR-0631). Bytes, latin1 headers, repeated headers and replies with a
`Content-Length` that do not end the socket arrive as in Node since PR #1027
(`pnpm exec tsx docs/backlog/net/reference/framed-reply.mjs`, Node v24.16.0).

`Transfer-Encoding: chunked` with `3\r\nbad\r\n0\r\n\r\n`: Node `bad`; rifty the framing too. A status
outside 200-599 fails the exchange with `ECONNRESET`; Node passes 700. `100`, `102`, `103` before the
reply are skipped: the client's `'continue'` and `'information'` do not come.

## Question

Read the reply with an HTTP response parser rifty already carries, or by hand?
