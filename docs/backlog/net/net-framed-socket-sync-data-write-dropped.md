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

Not net-only (readline-prompt-parity branch, 2026-12-18, also on `0fe71e7f7`): a
`PassThrough` chunk written as `Buffer.from([0xe2, 0x82])` prints
`Buffer.isBuffer(d)`, `d.constructor.name`, `Object.getPrototypeOf(d) === Buffer.prototype`,
`require('buffer').Buffer === Buffer` → Node `true Buffer true true`, `runInRifty`
`false Buffer false false`: the global itself is not `node:buffer`'s. no-COI and the
isolate not probed. Browser copies: traps `prod-dual-copy-buffer`.

## Next

Owner net. Trigger: a guest parsing a framed request as a Buffer.
