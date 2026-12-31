---
area: distribution
status: draft
title: Beside a project command restart(), stopResident() and dispose() lose what still runs writes after the flush was asked; reported, not prevented
created: 2026-12-24
why: Beside a project command the stop before the final flush only answers (ADR-0697) - nothing dies and the store is not sealed - so a write another program of the Worker makes after the flush was asked dies with the Worker; `unflushedWrites` is `true` for it, and also for a command that ended cleanly with everything on disk
sources: [docs/adr/distribution/0697-before-its-final-flush-the-no-coi-worker-s-program-dies-in-place.md, docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, packages/rifty/README.md]
code: [packages/rifty/src/sandbox.ts, packages/runtime-js/src/runtime-worker-boot.ts, packages/workbench/src/workers/no-coi-owner-stop.ts]
---

## Context

Found in the cross-review of PR #1399. Closed by ADR-0697 for a Worker with no command at the call: its
program dies and its store is sealed before the flush. Left: a call beside a project command. A death there would
cut the command, a wait for its quiet would follow its writes, so the stop only answers; the command, and an
`eval` beside it, run on until the flush's answer, and a command over by then leaves the `eval` alone. Measured
2026-12-29 (delta review of PR 1827, Chromium, 1 s a segment write): an `eval` writing on a timer, a command
ending during the flush: the page saw write 102, the disk had 52, and the report was `false`.

Since then the page counts a command running at the call, once, and reports `true` whatever became of it
(rows: `sdk-restart-flush.fault.spec.ts` "restart as a command ends during its flush …" ×2). None starts past the
call: `project.run` refuses during a restart. The price: a command that ends cleanly in the flush, everything on
disk, is reported `true` too.

What would close it: a stop that also covers a command's program (it dies at its quiet point or its bound as the
resident does, its completion settles as cut), so the store is sealed there too. Kill condition: those two rows
flip to a disk no older than what the page saw, and `false`.

## Challenge

challenge: 2026-12-29 — not run (a declared gap narrowed; README §Challenge).
