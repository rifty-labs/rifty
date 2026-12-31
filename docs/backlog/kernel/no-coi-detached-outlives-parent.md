---
area: kernel
status: draft
title: On no-COI a `detached` process ends with the process that started it, and Stop reaches a `detached` grandchild
created: 2026-12-31
why: a program starts its long work or a daemon with `detached` so that Ctrl-C and its own end pass it by; on no-COI that work is lost at Stop
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/child-lifecycle-gaps.md]
code: [packages/kernel/src/process-signals.ts, packages/kernel/src/process-manager.ts, packages/workbench/src/workers/no-coi-invocation-scope.ts, packages/runtime-js/src/internal/detached-children.ts]
---

## Context

Found in the review of PR #2210 (Stop reaches the command's children, audit B13). `node grand.cjs`, Stop at `up`, in the
no-COI SDK, Chromium; Node v24.16.0, `process.kill(-pid, 'SIGINT')` to the command's group:

- `grand.cjs`: `spawn('node', ['middle.cjs'], { stdio: 'inherit' })`, `process.on('SIGINT', () => {})`;
- `middle.cjs`: the same with `spawn('node', ['finishes.cjs'], { stdio: 'inherit', detached: true })`;
- `finishes.cjs`: prints `up`, writes a file after 300 ms, exits 6.

Node: `finishes.cjs` hears nothing and finishes, 6, the file there. rifty: it dies of SIGINT, no file (`tests/no-coi/no-coi-stop.spec.ts`,
row `declared detached grandchild`). Until PR #2210 Stop reached no child: it finished where the whole command ended within Stop's 1 s,
and past that ended with the replaced Worker.

As read: only the realm that starts a child knows it is `detached` (`detached-children.ts`), so Stop leaves out the command's own
such children; below them `SignalDelivery.tree` takes every descendant of the root table. With no SIGINT listener in `middle.cjs`
`finishes.cjs` ends with it whatever the signal does: the end of a process ends its descendants (`terminateDescendants`).

Same root, same-realm children: `runtime-js/child-lifecycle-gaps` (`detached` + `unref()`: «First a program has to outlive its parent»).

## Question

What owns a `detached` process once its parent is gone on no-COI, and until when: the command, the toolchain Worker, the sandbox?
Then the root table has to know `detached` for a group's signal and for a parent's end.
