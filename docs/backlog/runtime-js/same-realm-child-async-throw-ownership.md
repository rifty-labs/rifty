---
area: runtime-js
status: draft
title: Indirect child callbacks can lose their process
created: 2026-07-28
why: An exception during nested spawn timeout handling can reach the root instead of the child.
sources: [ADR-0326, Node-v24.16.0-probe, docs/backlog/runtime-js/stream-core-node-sources.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/io/src/streams/child-pipe-callback.ts]
---

## Remaining cases

PR #803 covers timer, IPC, parent-delivered SIGUSR2, stdio and `fs.stat` throws
on the direct file-child route. See parity `child_process/same-realm-callback-owner`.

The proxied stdin and stdout cases now match Node 24.16.0 in
`child_process/same-realm-child-stream-owner`. The immediate parent catches
the throw and observes close.

A nested spawn deadline invoking a guest override of `child.kill` that throws
can report to the root. Other fs callback adapters, promise jobs and
native await are outside the direct callback boundary. See `child-lifecycle-gaps`
for stdin and disconnect ordering.
