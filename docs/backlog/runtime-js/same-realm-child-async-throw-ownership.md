---
area: runtime-js
status: draft
title: Proxied child pipes and indirect callbacks lose their process
created: 2026-07-28
why: A listener on a proxied child pipe can fail the root while its own process reports success.
sources: [ADR-0326, Node-v24.16.0-probe, docs/backlog/runtime-js/stream-core-node-sources.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/io/src/streams/child-pipe-callback.ts]
---

## Remaining cases

PR #803 covers timer, IPC, parent-delivered SIGUSR2, stdio and `fs.stat` throws
on the direct file-child route. See parity `child_process/same-realm-callback-owner`.

Node 24.16.0 against main `650a7269c` and `6602f4418`, in-process.
In a middle child, throw from `new Proxy(c.stdout, {}).on('data', fail)` or
`new Proxy(c.stdin, {}).write('hi', fail)`. Node calls the middle child's
exception handler and closes the leaf. Here the root catches both throws and
the read can lose close. The pipe binding uses object identity. Recheck both
when the browser stream-core switch gives each child its own core
(`stream-core-node-sources`). Pin in `child_process-retirement.test.ts`.

A nested spawn deadline invoking a guest override of `child.kill` that throws
can also report to the root. Other fs callback adapters, promise jobs and
native await are outside the direct callback boundary. See `child-lifecycle-gaps`
for stdin and disconnect ordering.
