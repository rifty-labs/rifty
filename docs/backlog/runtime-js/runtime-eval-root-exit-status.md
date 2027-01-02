---
area: runtime-js
status: draft
title: The exit status a runtime.eval program sets without a synchronous exit() is not told
created: 2027-01-02
why: In the SDK Worker without a toolchain the embedder learns a status only from a synchronous `process.exit(n)`; `process.exitCode = 4` is lost
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/reference/sdk-worker-async-error-has-no-owner/main-and-node.json]
code: [packages/runtime-js/src/runtime-program.ts, packages/runtime-js/src/protocol.ts]
---

## Context

`runtime.eval` answers at the end of the code (`evaluate`, `runtime-program.ts`). Chromium 148, main `5910f7eec2`, against
`node -e` v24.16.0, 5 runs each (rows `root sync exit(3)`, `root exitCode = 4`):

| Program | Node | main |
|---|---|---|
| `process.exit(3)` in the body | status 3 | answer `ok: false`, `process.exit(3)`; stderr `Error: process.exit(3)`; the next evaluation runs |
| `process.exitCode = 4` | status 4 | answer `ok: true`, nothing on stdout or stderr |

A later `process.exit(3)` (a microtask, a timer, a promise job, a tick, a callback): `sdk-worker-async-error-has-no-owner`.

## Question

Which channel gives the embedder this status, if any: an answer at a drained loop, as `node -e` ends, or a host event with the
code while the Worker lives. Both change the public SDK surface.
