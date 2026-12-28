---
area: distribution
status: draft
title: During the OPFS flush wait of restart(), stopResident() and dispose() a child process's server still answers the origin's other realms
created: 2026-12-27
why: Since ADR-0697 the owner's program dies before the final flush, but its child processes (no-COI child Workers, ADR-0673) are ended only with the owner's termination; until then a child's server answers other sandboxes and tabs of the origin and holds its port (usually ms, up to 30 s)
sources: [docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md, docs/adr/kernel/0548-ending-realms-leave-nested-workers-to-the-context-destruction-cascade.md, tests/no-coi/sdk-stop-guest.fault.spec.ts]
code: [packages/workbench/src/workers/no-coi-owner-stop.ts, packages/workbench/src/workers/no-coi-child-entry.ts, packages/kernel/src/process-manager.ts]
---

## Context

Found in the cross-review of PR #1754; the owner realm's part is closed by ADR-0697 (its rows in
`tests/no-coi/sdk-dispose-flush.fault.spec.ts` "… wait:" flipped). Left, declared by the manager
(2026-12-27, PR 1 of quiesce-before-flush): a child process realm serves its own ports to siblings
(`no-coi-child-entry.ts` net builtins), holding each port's Web Lock (ADR-0731), and nothing ends it at the stop. Its fs requests past the stop get
no answer (it waits in the first, lands nothing, sees no error; a page busy past the 30 s total bound:
the Service Worker's relay fails it 30 s in, `child filesystem transport failed (504); mutation outcome
unknown`), so only a child that does not write keeps serving; a forked one too, its IPC ended at its parent's death. Row: `sdk-stop-guest.fault.spec.ts` "stopResident(): a child process is not ended at the stop …"
(`during: { fetched: 'child', bound: 'EADDRINUSE' }`). Nor is it only serving: measured in the round-2
review of PR 1827 (stopResident, ~6 s wait), a child's `fetch` every 100 ms reached another sandbox 56
times and the outside 56 times past the stop, and its `listen` 3 s in bound a new port. Nor does the
owner's program wait for its children: it dies at the first check with no fs request of its own in
flight (ADR-0697 §2); a child's requests are in the child's pool and get no answer, so a chain a child
began is cut at the stop. Nor are they only the children of before the stop: one the program spawns in
the wait starts, and one that asks the fs nothing serves another sandbox and binds until terminate
(round-3 review of PR 1827: `ports [5198]` told 0.9 s in, `[]` only at terminate).

What would close it: the owner ends its children at the stop, before the barrier, with ADR-0548's
retention of nested Workers measured by a `page.workers()` row. Kill condition: that row's `during` flips
to `{ fetched: 'failed', bound: 'bound' }`, and a row of a child's requests and `listen` past the stop
sees none leave and none bind; a chain a child began before the call lands whole.

## Challenge

challenge: 2026-12-27 — not run (narrowed declared gap; README §Challenge).
