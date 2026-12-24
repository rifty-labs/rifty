---
area: kernel
status: draft
title: A no-COI child nested in its parent can keep its Worker after it ended
created: 2026-10-25
why: a no-COI process tree is Workers nested in Workers, and Chromium drops the termination notice of one that ends shortly before its parent's realm does
user_story: As a dev whose no-COI sandbox runs a script that spawns children, I want every Worker thread released, but some stay until reload
sources: [docs/adr/kernel/0666-a-spawn-child-s-worker-is-created-served-and-ended-by-the-realm-that-answers-its-parent-s-requests.md, docs/process/traps.md]
code: [packages/runtime-js/src/ipc/no-coi-child-process.ts, packages/workbench/src/support/support-worker.ts]
---

## Context

COI is done: no guest realm holds a kernel Worker (ADR-0647, ADR-0666). Mechanism and standalone repro:
ADR-0548 §Context, `reference/nested-worker-notice-drop-repro`, trap `nested-worker-notice-drop`.

Left, no-COI, where a child has no ring and so no host: a tree three levels deep that ended by itself
left a Worker in 9 of 60 runs under load. Its cleanup calls `terminate()` in the parent's realm.

Same drop, never seen: `support-worker.ts` ends its child, then `check-sandbox-support.ts` ends it.

Next probe: the no-COI page as host too. A child asks its parent by synchronous XHR already; the
constructing request could go the same way to the realm that answers it.

2026-12-23 (#1230, review of #1054), Chromium 148, a process that ends by itself right after its child:
`no-coi-child-processes.spec.ts` `nested.cjs (preferred)` kept a Worker in 1 of 40 on main `806a0a49b` and 1
of 40 with #1054. The cleanup of `no-coi-child-process.ts` terminates the ended child; the parent's drain is
over and its own parent terminates it. Same without rifty (`reference/nested-worker-notice-drop-repro/ends.mjs`,
40 each, the parent busy 5 ms after its report): what stays is the parent, 38; after `setTimeout(0)` 37; after
a Web Lock the child held 20, so its release is no proof the notice was read; after 20 ms 0; child left to the
parent's end 0.

Tried and dropped: the parent's loop held 20 ms from the child's `terminate()`. 480 parents each, five at a
time, alternating on main `806a0a49b`: 17 kept without, 6 with. Not worth a timer that proves nothing.
