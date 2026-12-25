---
area: net
status: draft
title: A WebSocket client can reach a port that began to listen after it dialled
created: 2026-12-25
why: Node refuses such a dial with ECONNREFUSED at once; rifty's client connects when its own realm lock comes later than the server's `listen`
sources: ["PR #1377 review, 2026-12-25: vitest with the client's realm lock held back 750 ms, against Node v24.16.0"]
code: [packages/net/src/http/client-upgrade.ts]
---

## Context

`openWebSocketClientUpgrade` asks at the dial whether the port's channel is held (`listened`), but posts
`open` only once its own realm lock is held, and never looks at that answer first. A server that began to
listen in between accepts. It takes a late lock and a late `listen` at once; not seen outside the probe.

## Next

Do not post `open` when `listened` is false, without refusing a server whose own lock is still being
granted as its client dials (`listen`, then a message to the client).
