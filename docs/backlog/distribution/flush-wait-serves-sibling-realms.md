---
area: distribution
status: draft
title: During the OPFS flush wait of restart(), stopResident() and dispose() a child process's server, and a port the owner's program opens in the wait, still answer the origin's other realms
created: 2026-12-27
why: Since ADR-0697 the owner's program dies before the final flush, but its child processes (no-COI child Workers, ADR-0673) are ended only with the owner's termination; until then a child's server answers other sandboxes and tabs of the origin and holds its port (usually ms, up to 30 s); so does a port the owner's program itself opens in the wait, till its death
sources: [docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md, docs/adr/kernel/0548-ending-realms-leave-nested-workers-to-the-context-destruction-cascade.md, tests/no-coi/sdk-stop-guest.fault.spec.ts]
code: [packages/workbench/src/workers/no-coi-owner-stop.ts, packages/workbench/src/workers/no-coi-net.ts, packages/workbench/src/workers/no-coi-program-core.ts, packages/workbench/src/workers/no-coi-child-entry.ts, packages/kernel/src/process-manager.ts]
---

## Context

Found in the cross-review of PR #1754; the owner realm's part as open at the stop is closed by ADR-0697 (its rows in
`tests/no-coi/sdk-dispose-flush.fault.spec.ts` "… wait:" flipped). Left, declared by the manager
(2026-12-27, PR 1 of quiesce-before-flush): a child process realm serves its own ports to siblings
(`no-coi-child-entry.ts` net builtins), holding each port's Web Lock (ADR-0731), and nothing ends it at the stop. Its fs requests past the stop get
no answer (it waits in the first, lands nothing, sees no error; a page busy past the 30 s total bound:
the Service Worker's relay, or by the reply file its own clock, fails it 30 s in, `child filesystem transport failed (504); mutation outcome
unknown`), so only a child that does not write keeps serving; a forked one too, its IPC ended at its parent's death. Row: `sdk-stop-guest.fault.spec.ts` "stopResident(): a child process is not ended at the stop …"
(`during: { fetched: 'child', bound: 'EADDRINUSE' }`). Nor is it only serving: measured in the round-2
review of PR 1827 (stopResident, ~6 s wait), a child's `fetch` every 100 ms reached another sandbox 56
times and the outside 56 times past the stop, and its `listen` 3 s in bound a new port. Nor does the
owner's program wait for its children: it dies at the first check with no fs request of its own in
flight (ADR-0697 §2); a child's requests are in the child's pool and get no answer, so a chain a child
began is cut at the stop. Nor are they only the children of before the stop: one the program spawns in
the wait starts, and one that asks the fs nothing serves another sandbox and binds until terminate
(round-3 review of PR 1827: `ports [5198]` told 0.9 s in, `[]` only at terminate).
Nor only the children: a port the owner's program itself opens in the wait lives until its death and is
served and told, as on main for the whole flush (declared, manager 2026-12-28, PR 1 of
quiesce-before-flush). Measured (round 3, a resident's `listen` in the wait): `ports [] → [5198]` and a
`previewUrl` 310 ms in, a client in another sandbox answered, its write on disk, `[]` at the death
(1829 ms). Row: `sdk-stop-guest.fault.spec.ts` "stopResident(): in the wait before its death (ways) …"
(`ports: [[], [SIDE], []]`).

Nor is a child's port free at once: one that waits for a file answer when the owner ends runs on (ADR-0737: up to
2 s, its reply file unmarked), and past the stop every child that asks the fs waits. Measured 2026-12-29 (Chromium,
one run each, a child that writes on a timer and serves a port, `stopResident()`): the port free 2.1 s after the
call settled; 0.5 s on main (1653727519, no stop: the child is seldom waiting; there it lost 249 of the 767
writes it saw done, reported `false`). A dev server's own case did not show it (2026-12-29, 130 stop-and-start-again
rounds on each side, head 1290012fde and main ed695c133b: a program that forks a listening, `fs.watch`ing child, idle
and with 1 or 50 files saved at the call; `vite`, which listens in the owner's realm; `npm run dev`): the same port
every time, no `EADDRINUSE`, the first port free at most 10 ms after the call on both. How many rounds caught the
child waiting was not read; `restart()` leaves it only ms. A `listen`
elsewhere waits for a silent holder up to 30 s (`net/src/cross-realm/port-claim.ts`), so by the code such a hold makes
the next start later, not refused; the second delta review's 6 restarts of 6, one polling files every 5 ms, came up in
375–482 ms. Ended ahead of the owner's own end they would
meet ADR-0548's retention: the same measurement as below.

First step of PR 2 (manager, 2026-12-29), an idea not tried: at the last flush's answer, before the owner ends
itself, #2018's "ended" mark goes into the waiting children's reply files, with no `terminate()`: a waiting child wakes
and its Worker can go at once. To measure (ADR-0548): `page.workers()` back at its count from before the start after
repeated stop and start, children waiting at each stop.

What would close it: one state "past the stop no serving", the children's and the owner's. The owner ends
its children at the stop, before the barrier, with ADR-0548's retention of nested Workers measured by a
`page.workers()` row; past the stop a port's registration takes no Web Lock, serves no sibling, is not
told to the page, a request to it is refused. Kill condition: that row's `during` flips to
`{ fetched: 'failed', bound: 'bound' }`, a row of a child's requests and `listen` past the stop sees none
leave and none bind, a chain a child began before the call lands whole, and the wait row's `ports` flips
to `[[], []]` with the client refused.

## Challenge

challenge: 2026-12-27 — not run (narrowed declared gap; README §Challenge).
