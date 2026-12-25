---
area: kernel
status: draft
title: A realm that ends a Worker and is ended right after can keep its thread
created: 2026-10-25
why: Chromium drops the termination notice of a Worker that ends shortly before the realm that created it does, and keeps that realm
user_story: As a dev who disposes a sandbox or a support probe right after a child ended, I want every Worker thread released, but some stay until reload
sources: [docs/adr/kernel/0673-a-no-coi-child-s-worker-is-created-served-and-ended-by-the-owner.md, docs/process/traps.md]
code: [packages/runtime-js/src/ipc/no-coi-child-host.ts, packages/workbench/src/support/support-worker.ts, packages/workbench/src/workers/owner-end.ts]
---

## Context

No guest realm holds a Worker in either tier (ADR-0647, ADR-0666, ADR-0673). Mechanism and
standalone repro: ADR-0548 §Context, `reference/nested-worker-notice-drop-repro`, trap
`nested-worker-notice-drop`.

Closed: a Workbench close over a live run, alone or after a project close. The owner's end waits
250 ms after the last Worker it ended (ADR-0548 Correction 2026-12-25, #1572).

Left:
- A Workbench owner child whose end takes longer than 250 ms after `terminate()` (a busy shutdown
  spends them); a Worker ended after the last read, in the entry's drain before `self.close()`; a
  hung owner, a throw before `endWorkbenchOwner`; a page kill (`workbench-browser-owner.ts`
  `failProtocol`, a failed project close). A fatal owner waits.
- Never seen in a test: the no-COI owner ends a child (`no-coi-child-host.ts`), and the page ends the
  owner right after: sandbox dispose, a retired realm (ADR-0581). The shape root children always had.
  The toolchain owner (`runtime-js/src/host.ts`) is a second call site; `endWorkbenchOwner` misses it.
- `support-worker.ts` ends its child, then `check-sandbox-support.ts` ends it.

Measured for #1230 (Chromium 148, page → owner → P → C, 40 each): P terminates C, the owner ends P:
4 kept with P idle, 34 with P busy 5 ms; C left to P's end 1, C closing itself 5 of 80; C created and
ended by the owner 0 of 80.

A cure that moves the owner's idle after its exit frame (close() settles at once) must first free
the writer guard: `.rifty-replica-v1/writer.lock` is a SyncAccessHandle released only at thread end
(ADR-0428); `closeAll()` has no production caller but the open-failure path.
