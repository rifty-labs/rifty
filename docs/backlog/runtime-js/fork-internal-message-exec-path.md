---
area: runtime-js
status: draft
title: "Fork: `NODE_` messages reach `message`, a foreign `execPath` is ignored"
created: 2026-12-23
why: "a program that names its messages `NODE_…` hears them where Node does not; `fork(f, { execPath })` runs another program than the one asked for"
sources: [PR-1054, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/node-ipc-channel.ts, packages/runtime-js/src/builtins/child_process.ts]
---

## Context

PR #1054 review, Node v24.16.0 against rifty; both gaps are on `main` too.

| Program | Node | rifty |
|---|---|---|
| `send({ cmd: 'NODE_X' })` | `'internalMessage'` on the other end, no `'message'` | `'message'` |
| `fork(f, { execPath: '/other' })` | starts `/other` with `f` as its argument | starts rifty's node, no error |

## Next

Owner runtime-js. Parity rows first. `execPath`: resolve it as `spawn` resolves a command, so a missing
one is `ENOENT`.
