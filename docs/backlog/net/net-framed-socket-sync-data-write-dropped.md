---
area: net
status: draft
title: Framed socket data events carry Uint8Array instead of Buffer
created: 2026-11-17
why: a net server cannot use Buffer methods on request chunks
sources: [docs/backlog/net/net-framed-socket-utf8-response-decode.md]
code: [packages/net/src/net.ts]
---

## Context

Unit 8b, `packages/isolate-host/tests/fixtures/streams-scenario/g-net-server.cjs`
against Node v24.16.0. The synchronous reply now reaches the client (`200 hi`)
and `destroy(err)` reports error, close and client `ECONNRESET`. In process the first
data chunk still fails `Buffer.isBuffer`. Workbench and SDK match Node.

## Next

Owner net. Trigger: a guest parsing a framed request as a Buffer.
