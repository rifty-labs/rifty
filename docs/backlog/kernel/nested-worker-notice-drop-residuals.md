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

The published support child now posts its result and stays alive until the page terminates the
probe. Neither Worker initiates child shutdown. Chromium 148, packed React host, child response
delayed 150 ms, install 404: 2/8 pages kept `support-worker.js` past 30 s before, 0/48 after
(no dedicated Worker targets or renderer DedicatedWorker threads before page close).

Left:
- A Workbench owner child whose end takes longer than 250 ms after `terminate()` (a busy shutdown
  spends them); a Worker ended after the last read, in the entry's drain before `self.close()`; a
  hung owner, a throw before `endWorkbenchOwner`; a page kill (`workbench-browser-owner.ts`
  `failProtocol`, a failed project close). A fatal owner waits.
- Without isolation: a program ends its own child or thread, and its realm is retired right after. What it leaves
  behind at its end is closed (ADR-0747 §6: a retired owner takes them with it), but where its last flush ends just
  after the 250 ms at which it terminates them.
  The toolchain owner (`runtime-js/src/host.ts`) is a second call site; `endWorkbenchOwner` misses it.
- A support child that exits independently (failed script load or an old self-closing asset)
  can still race the page ending the probe. The successful reply test covers matched assets.

Measured for #1230 (Chromium 148, page → owner → P → C, 40 each): P terminates C, the owner ends P:
4 kept with P idle, 34 with P busy 5 ms; C left to P's end 1, C closing itself 5 of 80; C created and
ended by the owner 0 of 80.

A cure that moves the owner's idle after its exit frame (close() settles at once) must first free
the writer guard: `.rifty-replica-v1/writer.lock` is a SyncAccessHandle released only at thread end
(ADR-0428); `closeAll()` has no production caller but the open-failure path.
