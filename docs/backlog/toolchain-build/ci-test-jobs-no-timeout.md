---
area: toolchain-build
status: draft
title: CI jobs share one 90 min bound — a hung test file holds a runner (and main's push runs) that long
created: 2026-12-07
why: a test file that hangs where no Vitest bound applies (collection-time await, a fully sync row) ends only at the job's 90 min (GitHub's 6 h until 2026-12-28); on a merge-queue candidate it holds the queue that long
epic: ci-throughput-5x
sources: [PR t3/isolate-host-url-legacy-bound, .github/workflows/ci.yml, GitHub docs (workflow syntax timeout-minutes; GitHub-hosted runners), CI job 146594140431 log, .github/workflows/nightly.yml, actions/runner src/Runner.Worker/JobExtension.cs @cf65f3ec:588-593, actions/runner src/Runner.Worker/JobExtension.cs @cf65f3ec:888-930, docs/backlog/toolchain-build/isolate-host-sync-node-oracles.md]
code: [.github/workflows/ci.yml, packages/isolate-host/tests/support.ts, packages/isolate-host/src/pool.ts]
---

## Context

Facts (2026-12-07, main + PR t3/isolate-host-url-legacy-bound):

- `.github/workflows/ci.yml` (then; bounded since, below): no job sets `timeout-minutes` (grep), so each job runs up to
  GitHub's default 360 min (GitHub docs). `nightly.yml` sets them («≥2x the slowest shard … a hang never burns
  6 h», `:45`); `ci.yml`, which runs every PR and every merge-queue candidate (`merge_group`), does not.
- Vitest (2.1.9) bounds rows and hooks only: no per-file or collection timeout (`teardownTimeout`
  bounds Vitest's own close on exit).
  A file awaiting a hung child at collection, or a fully sync row, is under no Vitest bound
  (`isolate-host-sync-node-oracles.md` lists the isolate-host ones).
- The runner's «Cleaning up orphan processes» (printed in isolate-host job logs, e.g. job 146594140431) kills only
  processes whose environment carries the job's `RUNNER_TRACKING_ID` (actions/runner
  `JobExtension.cs` @cf65f3ec: set at `:588–593`, matched at `:888–930`). A child spawned with
  `env: {}` — the isolate-host Node oracles and workers (19 spawn sites in 16 files of
  `packages/isolate-host/tests`, `tests/support.ts` `nodeEval`/`nodeSequence` and the test
  worker `wire.ts:46` among them; the product pool's workers, `src/pool.ts:219–220`) — lacks it and is not killed by that step. On `ubuntu-24.04` GitHub-hosted runners the VM is
  discarded after the job (GitHub docs), which ends it.

Jobs bounded since 2026-12-28: every `ci.yml` job, 90 min (≈ 3× the slowest shard, 29 min;
the queue's `check_response_timeout_minutes`, 90 as read that day): `main`'s push runs go one at
a time (ADR-0588 correction), a hung one would hold the next for 6 h.

Steps bounded tighter: `CI gate` «Download executed test ids», 5 min — first bounded
on a hang seen in CI (the action held 175 s after its download finished, job 146723191374; a trip
is the artifact service, not the PR; it covers the step's three attempts, #1432); `unit-and-conformance` host-load step, 10 min; `e2e-chromium`
packed step, 28 min (≥2× its ~820 s on EPYC 7763); `unit-and-conformance` isolate-host step, 25 min
(13.0 min the slowest of 104 green ones, 2026-12-24).

A lost runner is another case: the isolate-host lane lost three (#932; the third held a queue candidate
56 min, until cancelled by hand). The step keeps no conclusion and no log. The runner enforces a step's
`timeout-minutes`, so whether it fires then is not known. The merge queue's own limit does not depend on
the runner: `check_response_timeout_minutes` in the `main` ruleset, 360 (read 2026-12-24; 90 on 2026-12-28).

Not measured: a test-file hang observed in CI.

## Question

What bounds a CI test job today, end to end — and what should?

- What should the queue's `check_response_timeout_minutes` be (90 today, the user's setting)?
- A tighter `timeout-minutes` per lane than the shared 90: from which durations (the recorded
  `tools/ci/test-durations.json`, the slowest CPU class EPYC 7763), at what margin?
- Does a self-hosted runner, if ever used, need children that keep `RUNNER_TRACKING_ID`?

Not designed here: the rest stays open.

Dedup: no match in `docs/backlog`, the `ci-throughput-5x` map, `traps.md`, ADR §Declined concepts
(grep `timeout-minutes`, `RUNNER_TRACKING_ID`, `orphan`, 2026-12-07).
