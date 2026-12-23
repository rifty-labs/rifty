---
area: runtime-js
status: draft
title: "Fork IPC: `send` gives no backpressure, a second `disconnect()` no error"
created: 2026-12-23
why: "Node returns `false` from `send` once 128 KiB wait in the pipe, and reports `disconnect()` on a closed channel; rifty returns `true` and stays silent"
sources: [PR-1054, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/node-ipc-channel.ts, packages/runtime-js/src/builtins/child_process-child.ts, packages/runtime-js/src/builtins/process.ts, packages/runtime-js/src/builtins/child_process-exec.ts]
---

## Context

PR #1054 review, Node v24.16.0 against rifty (COI, no-COI, same-realm):

| Program | Node | rifty |
|---|---|---|
| `c.send('x'.repeat(1 << 20), cb)` | `false`; `cb` after the write, behind promises | `true`; `cb` on the next tick |
| `c.disconnect(); c.disconnect()`, either end | `'error'` `ERR_IPC_DISCONNECTED` in the call | nothing |

A `MessagePort` reports no write completion, so `false` needs an acknowledgement from the reader: a
payload-size check alone would not be Node's.

## Next

Owner runtime-js. Trigger: a program that paces itself by `send`'s result, or one that listens for the
error. Parity rows first.
