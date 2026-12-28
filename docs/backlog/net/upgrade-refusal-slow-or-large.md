---
area: net
status: draft
title: A refused WebSocket handshake that is slow or large differs from Node
created: 2026-12-27
why: a client with a short timeout gives up on a server that sends the head of its answer in pieces, and a large refusal nobody reads fills memory
sources: ["Review of the handshake headers, 2026-12-27: paired scripts on Node v24.16.0 and rifty"]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/http/client-upgrade.ts, packages/net/src/http/reply.ts]
---

## Context

- **Head in pieces.** The server's socket sends a 101 once its head is whole, and `Reply` gives a
  refusal once its head is whole; until then the client counts no activity. The request has
  `setTimeout(90)`, the server writes the head in three pieces 60 ms apart: Node gives `response 401`
  (`upgrade` for a 101), rifty `timeout` and, if the program destroys the request, `ECONNRESET`.
- **Large body, no reader.** The server's socket hears no backpressure on a refusal: 12 MiB written
  while the client does not read are all queued at the client (`unbounded-read`); an ordinary answer
  stops its writer. No byte is lost once the reader goes on. Same cause as
  `net/ws-bridge-flow-control`: the bridge has no drain signal.

## Next

Pieces: a `reply` for bytes of an unfinished head, counted by the client as activity of its socket.
Body: with the flow control of the bridge, not before it.
