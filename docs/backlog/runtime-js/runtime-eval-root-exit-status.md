---
area: runtime-js
status: draft
title: The exit status of a runtime.eval program that ends after its answer
created: 2027-01-02
why: In the SDK Worker without a toolchain an `exit(n)` in a timer, or a `process.exitCode` without `exit()`, reaches the embedder as stderr text at best, not as a status
sources: [docs/public/compat/process.md, tests/browser-unit/bare-worker-realm-errors.spec.ts, tools/node-parity-runner/cases/process/bare-worker-error-forms.case.ts]
code: [packages/runtime-js/src/runtime-worker-root.ts, packages/runtime-js/src/runtime-program.ts, packages/runtime-js/src/protocol.ts]
---

## Context

The Worker of a `createSandbox` without a toolchain runs `runtime.eval` as a REPL: it answers at the end of the
code (`evaluate`, `runtime-program.ts`), its root idle between evaluations (`resetNodeProcessExit(riftyProcess, true)`).
After B45 an end while the evaluation waits is its answer (`ok: false`, `process.exit(n)` or the error); an end after the
answer has no channel. Chromium, B45 branch on main ed02364895 (browser-unit `bare-worker-realm-errors`); Node: parity
`process/bare-worker-error-forms`:

| Program | Node (`node -e`, 24.16.0) | B45 |
|---|---|---|
| `setTimeout(() => process.exit(3), 0)` | status 3 | answer `ok: true`; stderr `Error: process.exit(3)` |
| `Promise.reject(new Error('boom'))` in the body | status 1, report | answer `ok: true` (the browser tells the rejection in a task after the answer); stderr the report |
| `process.exitCode = 4` | status 4 | answer `ok: true`; nothing |

## Question

Which channel gives the embedder this status, if any: `runtime.eval` answering at a drained loop as `node -e` (every
evaluation's answer later — a `setTimeout(0)` of the code runs before it; an embedder sees answers and timer output in
another order), or a host event with the code while the Worker lives (a new event of the public protocol)? Both change
the public SDK surface; neither is decided.
