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
