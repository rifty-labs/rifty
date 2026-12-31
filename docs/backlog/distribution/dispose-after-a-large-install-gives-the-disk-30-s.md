---
area: distribution
status: draft
title: dispose() or restart() after a large install gives the disk only 30 s; what is still being saved then is lost and reported unflushed
created: 2026-12-29
why: The page's total bound on the final flush (`RESTART_FLUSH_TIMEOUT_MS`, 30 s from the call, PR #1399) cannot tell a disk that stands still from one that is saving a large tree, so a healthy save longer than it ends with the Worker terminated and `unflushedWrites` `true`
user_story: As a developer whose app installs a large project and then disposes or restarts the sandbox, I want what is still being saved to reach the disk, but today the Worker is terminated 30 s after the call however steadily it saves
sources: [docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, docs/adr/playground/0359-durability-drain-progress-as-a-health-event-kind-on-the-workbench-owner-port.md, packages/rifty/README.md]
code: [packages/rifty/src/sandbox-restart.ts, packages/vfs/src/opfs-drain-scheduler.ts, packages/runtime-js/src/runtime-worker-boot.ts]
---

## Question

What should bound the final flush of `restart()`, `stopResident()` and `dispose()` where the disk is slow, not stuck?

- **A bound on standing still, not on the total:** the 30 s count from the last progress of the save. The drain
  already counts its settled writes for an observer (`observeFlushProgress`, ADR-0359); the page asks for none.
- **A bound the caller supplies,** the 30 s its default.

Neither is enough alone. The store has a bound of its own: a batch is reported failed 30 s after its start
(`PERSIST_OPERATION_REPORT_TIMEOUT_MS`, `opfs-drain-scheduler.ts`), and the flush then answers a failure, whatever the
page would wait. And the progress counted is a whole batch, whose size behind a running commit has no limit: "30 s
from the last progress" cannot tell a long batch from a disk that stands still.

Either changes or adds to a number the README documents: the owner's decision. Whoever takes it re-takes the
numbers below first: the branch `t3/replica-delete-rename-cost` (in flight 2026-12-29) removes two costs from
the save itself that grow with the square of the tree, removal and rename.

## Context

The behaviour is main's since PR #1399, unchanged by ADR-0697, and honest: past the bound the report is `true`.

Reproduction of the bound: `tests/no-coi/sdk-restart-flush.fault.spec.ts` "a wedged OPFS write is let go at the
storage bound, unflushed and not kept" (a disk that stands still: `true`, the file lost). Not measured: a
`dispose()` or `restart()` that hit it over a disk that is saving. What stands is a save that long, in the other
host over the same store: COI Workbench, persisted, Chromium, real registry, 2026-12-29, one run each, under a
CPU profile, on a loaded machine (load 21–55); the evidence is on the homeserver,
`~/rifty-manager/evidence/install-profile-2026-12-29/` (`REPORT.md`, `owner-parts.txt`, `pe.txt`):

- Excalidraw, pnpm 11.28: of the owner thread's 473 s, 294 went to saving (digests 89, records 84, capture and
  commit 42, encoding 40, the native write 39).
- In that install two twin deliveries (`twin.ensure`) took 60.9 s together, the longer 33.5 s, so the other 27.4 s.
  Not the save alone: it also downloads the twin (`npm-client/src/twin-delivery.ts`). Both failed, `twin cache
  persistence failed`, and the install exited 1 (`pe.txt`): the flush they wait for reported a failure. Its cause is
  not in the files; the store's own 30 s would explain it, a guess. Since #2079 a delivery waits for a
  write past the 30 s to its real end, up to 5 min (`workbench/src/workers/twin-save.ts`).

Adjacent, not the same: `vfs/replica-writer-back-pressure.md` (how large one batch grows behind a commit),
`distribution/restart-loses-writes-after-flush-answer.md` (writes made after the flush was asked).

## Challenge

challenge: 2026-12-29 — not run (just-file capture of a question; README §Challenge).
