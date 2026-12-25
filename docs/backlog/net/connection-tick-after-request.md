---
area: net
status: draft
title: "What a `'connection'` listener queues runs after `'request'`"
created: 2026-12-25
why: a server that prepares a socket in `'connection'` through `process.nextTick` or a promise does not find it ready in `'request'`
sources: ["PR #1029 review, 2026-12-25"]
code: [packages/net/src/net.ts, packages/net/src/cross-realm/loopback.ts]
---

## Context

Chromium, COI, a client in another process; Node 24.16.0:

| queued in `'connection'` | Node | rifty |
|---|---|---|
| `process.nextTick` | connection, tick, request | connection, request, tick |
| a promise job | connection, promise, request | connection, request, promise; from the same process too |

`main` 6403a2ae47 is the same. `emitConnection` (`net.ts`) runs the listener in a nested `runTurn`, which drains
nothing inside the channel's event. The handler must start in that event and not in a promise job, or the reply of
`res.end(x, () => process.exit())` is lost (`net/process-exit-drops-given-reply`).

## Next

RED first: both rows as a parity case with two processes. A promise needs a real turn between the two events.
