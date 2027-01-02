---
area: toolchain-build
status: draft
title: "The I5 audit counts a `ci:rerun` whose job was cancelled before a runner took it as a re-roll, not as the journaled re-run"
created: 2027-01-02
why: "map M6 counts the journaled `ci:rerun` apart and never as a signal; a re-run job cancelled while queued has no runner, the model drops it from the test jobs, and the attempt reads as an unjournaled re-roll"
epic: ci-throughput-5x
sources: [docs/backlog/toolchain-build/reference/ci-rerun-cancelled-in-queue/probe.mjs, docs/backlog/toolchain-build/reference/ci-rerun-cancelled-in-queue/main.txt, docs/backlog/toolchain-build/reference/ci-rerun-cancelled-in-queue/real-queued-cancel.json, docs/backlog/epics/ci-throughput-5x/map.md, PR #2236]
code: [tools/ci/src/audit.mjs, tools/ci/src/model.mjs]
---

## Context

Left at the verdict of #2236 (G13), on `main` before it too. Tooling, not the product. `<ref>` =
`docs/backlog/toolchain-build/reference/ci-rerun-cancelled-in-queue`.

`node <ref>/probe.mjs`, `main` 3b44a6bb6e, 2027-01-02: `reRolls` (`audit.mjs`) over `loadModel` (`model.mjs`) of a made
history, nothing asked of GitHub: attempt 1 with one red test job, a live `ci:rerun` marker on it, attempt 2 re-running
only that job. `main.txt`:

```
attempt 2 green on a runner: the re-run job test true, runner GitHub Actions 1 | re-roll signals: none | journaled: run 1 attempt 2
attempt 2 cancelled on its runner (after 5 min): the re-run job test true, runner GitHub Actions 1 | re-roll signals: none | journaled: run 1 attempt 2
attempt 2 cancelled while queued (no runner): the re-run job test false, runner none | re-roll signals: run 1 attempt 2 | journaled: none
```

The made job has the shape GitHub gives a job cancelled before a runner took it: `real-queued-cancel.json`
(`gh api repos/rifty-labs/rifty/actions/jobs/164855994449`, read 2027-01-02: `runner_name` null, `started_at` set, 0
steps). By the code: `model.mjs` sets `test` only for a job that `ran` (a runner and both times); `reRolls` takes the
attempt as journaled only when exactly one test job re-ran and the marker names it — here none did.

No CI run was started or cancelled for this.

Dedup: map M6 (`ci:rerun` counted apart) and M7; `docs/process/traps.md` ci-cancelled-vs-timeout (how a cancel concludes; not the
audit); `tools/ci/src/report.test.ts` row "a red stands until the same job is green in its run: a ci:rerun cancelled or
still running answers nothing…" (#2236; its cancelled job has a runner). Nothing else in
backlog names `ci:rerun` (searched: ci:rerun, re-roll, journaled).

## Next

Owner toolchain-build (map unit 8). Trigger: a `ci:rerun` cancelled while queued in a report window.
