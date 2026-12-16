---
area: net
status: draft
title: The in-process parity runner sees two Buffer constructors
created: 2026-11-17
why: a framed server using global Buffer.isBuffer in the parity runner rejects a guest Buffer
sources: [docs/backlog/net/net-framed-socket-utf8-response-decode.md]
code: [tools/node-parity-runner/src/run-in-rifty.ts, packages/net/src/net.ts]
---

## Context

Unit 8b, `packages/isolate-host/tests/fixtures/streams-scenario/g-net-server.cjs`
against Node v24.16.0. The synchronous reply now reaches the client (`200 hi`)
and `destroy(err)` reports error, close and client `ECONNRESET`.

In `runInRifty`, inspect the first data chunk `d`. Global `Buffer.isBuffer(d)`
is false, `require('node:buffer').Buffer.isBuffer(d)` is true and
`typeof d.readUInt16BE` is `function`. The two constructors differ. Node,
Workbench, SDK and the operation matrix runner agree on `Buffer:true`.

## Next

Owner net. Trigger: a guest parsing a framed request as a Buffer.
