---
area: distribution
status: draft
title: restart() and dispose() drop unbarriered OPFS guest writes without a report
created: 2026-12-23
why: On OPFS storage a running resident bin's or `runtime.writeFile`'s write is lost by an SDK restart inside the replica spacing (ADR-0643), and `restart().unflushedWrites` stays false
sources: [docs/adr/vfs/0643-space-opfs-replica-batch-admissions-100-ms-apart.md, docs/adr/distribution/0377-no-coi-resident-tool-and-restart-lifecycle.md, docs/backlog/distribution/no-coi-bin-memory-restart.md]
code: [packages/rifty/src/sandbox.ts, packages/runtime-js/src/host.ts, packages/vfs/src/opfs-drain-scheduler.ts, packages/workbench/src/workers/no-coi-owner-core.ts]
---

## Context

Found in the cross-review of PR #1083 (ADR-0643). `sandbox.ts` `restart()` (replace path,
lines ~666-704) calls `current.dispose()` without a flush; `unflushedWrites` is set from
`pendingWrites` and `recordEffects`, i.e. SDK operations only. A write no barrier covers — a still
running resident bin's, or `runtime.writeFile` (`host.ts` sends `load-fixture`, no flush on that
path) — is on OPFS only when
its replica commit lands: when it follows the last admission by less than 100 ms, admitted at
most 100 ms after it is made, or when the commit then running lands if later (ADR-0643); otherwise,
as before, when the commit then running lands. A `restart()`/`dispose()` before that loses it and reports
`unflushedWrites: false`. The rifty README states this since PR #1083. Command, `runBin`
(`no-coi-owner-core.ts` `await flushMirror()` after the run) and install ends already flush.
Today's `restart()` does not wait on storage. Same class on ephemeral storage:
`no-coi-bin-memory-restart.md`; a related `dispose()` question: `sdk-dispose-running-command-outcome.md`.

## Question

Should `restart()`/`dispose()` cover unbarriered guest writes? Options seen, neither decided:
(a) a bounded flush before `dispose()` — `restart()` would then wait up to the report timeout
(`PERSIST_OPERATION_REPORT_TIMEOUT_MS` = 30 s) when OPFS is wedged, where today it does not wait on
storage; (b) unspiked idea: `unflushedWrites` also counts ops the old owner still holds (no such
RPC exists; its own bound undecided). Or keep today's contract (SDK operations only). User-owned;
the epic manager brings it to the user.
