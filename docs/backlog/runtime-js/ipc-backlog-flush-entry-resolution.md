---
area: runtime-js
status: draft
title: Release buffered `parentPort` messages after entry module resolution (not setTimeout(0))
created: 2026-06-20
why: parentPort gives its waiting messages on setTimeout(0), which only works while the entry module body fits one macrotask — Node delivers IPC strictly on event-loop turns, never mid-eval
user_story: As a worker entry that attaches its 'message' listener early but sets its handler later in the same module, I want buffered parent frames delivered only AFTER my module fully evaluated — like Node — but today delivery is a setTimeout(0) macrotask that merely happens to land after a single-macrotask entry body.
sources: [handoff-vite8-refactor-tails.md #4, packages/runtime-js/src/ipc/install-process.ts]
code: [packages/runtime-js/src/builtins/worker_threads-kernel.ts, packages/runtime-js/src/builtins/worker_threads.ts, packages/runtime-js/src/builtins/process.ts, packages/kernel/src/worker-entry.ts]
---

## Context

`worker_threads` only. Fork IPC left this item in PR #1054: it reads on the program's first loop turn, and
live Node 24.16.0 does not wait for a module's top-level await there (parity `child_process/ipc-delivery-esm`,
`polls`). Measure `parentPort` the same way before building the hook below.

`WorkerNodeProcessShim` buffers parent `ipc:message` frames that arrive before a
`'message'` listener attaches (ADR-0045 / ADR-0146), then flushes them. The flush
was moved `queueMicrotask` → `setTimeout(0)` so a buffered frame lands AFTER the
entry module finishes evaluating, not mid-eval. The forcing case: Rolldown's
`wasi-worker.mjs` calls `parentPort.on('message', d => globalThis.onmessage(d))`
near the TOP but assigns `globalThis.onmessage = …` on its LAST line; a microtask
flushed the `{__emnapi__:load}` frame in the gap → "globalThis.onmessage is not a
function".

Since B23 the process hands its buffered frames to `parentPort`'s own queue at once
(`kernelThreadPort`, `worker_threads-kernel.ts`); that queue gives each its `setTimeout(0)`
turn once a listener attaches — the same fragility, now there.

Not Node's yet, both older than B23:
- `parentPort.unref()` right after `on('message')`, nothing else holding the thread: the
  messages that wait are given before the thread ends; Node 24.16.0 ends it and gives none.
- An SDK thread in its parent's realm (no kernel Worker: `flushSameRealmMessages`,
  `worker_threads.ts`) still gets its early messages in one turn, B23's defect: microtasks
  run after all of them (`init,init,init`; Node `init,ready,ready`).

`setTimeout(0)` works **because the entry module body runs synchronously in one
macrotask**, so a macrotask scheduled during it fires after the whole body
(including the last-line handler assignment). It is fragile, not robust: if an
entry attaches its listener in one macrotask but sets its handler in a LATER one
(awaits between the `on(...)` and the handler assignment), the flush can still
land in the gap. Node never has this problem — IPC/worker messages deliver on
event-loop turns, never mid module-eval, regardless of the module's internal
async shape.

## Options or Next

Hold inbound delivery until the entry module **fully resolves**:
- The kernel bootstrap (`runEntryLifecycle`) knows exactly when `runEntry()`
  resolves. A **kernel post-entry hook** (symmetric to `setKernelPreEntryHook`,
  run for EVERY child right after the entry resolves and before finalize) would
  let `install-process` flip the shim from "buffer" to "deliver live" at the
  Node-correct moment.
- The existing **drain hook** can't carry this: it runs only for
  `serve !== true` children, but the Rolldown worker_threads children are spawned
  `serve: true` — exactly the ones that need the buffered `{__emnapi__:load}`
  frame. So a dedicated post-entry hook (all children) is required.
- A new kernel public API (`setKernelPostEntryHook`) is **IRREVERSIBLE** →
  promote this item to an ADR before implementing.

Keep the current `setTimeout(0)` until then (Node-aligned, working, commented).
Guard: do not regress `install-process-ipc.test.ts`; a robust version adds a test
where the entry sets its handler a macrotask AFTER attaching the listener and the
frame still arrives.

## Reversibility

REVERSIBLE provisional: today's `setTimeout(0)` is a CHANGELOG-recorded,
Node-aligned mechanism with a `TODO(backlog: runtime-js/ipc-backlog-flush-entry-resolution)`
marker at the flush site — an explicit, documented edge, not a silent stub. The
robust fix introduces a kernel public API → IRREVERSIBLE, recorded as a
superseding ADR when undertaken.
