---
area: distribution
status: draft
title: No-COI snapshot apply now matches npm install on localhost under load; where its remaining seconds go (OPFS flush, activationSnapshot) is not measured, and no quiet-machine reading exists
created: 2026-12-18
why: the snapshot is the user's main route; it should be no slower than installing the same lockfile, and the claim rests on a loaded machine
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/workers/no-coi-snapshot-application.ts, packages/workbench/src/glue/dep-snapshot.ts, packages/workbench/src/glue/dep-snapshot-application.ts, packages/workbench/src/glue/workspace-archive-overlay.ts]
---

## Context

Earlier readings (`pnpm bench:no-coi-build run`, 5 rounds): 9d48ac445, raw gzip archive, localhost
apply 3992 ms vs install 1590 (memory), 5187 vs 2945 (OPFS), ranges apart; 7bf3d9c83, Brotli, load
8→47, every pair overlapped (raw: perf/no-coi-build-times-{9d48ac445,7bf3d9c83}.json).

Bytes apply (`t3/no-coi-apply-bytes`, b7c08ecd1 vs base 0f1419411): the TAR stays bytes (no base64
round trip), the prepared-snapshot check reads only the lockfile and the files it plans from, header
fields parse byte by byte. Same Brotli snapshot (11905 KB, `sha256:f22ea14a…`), base/head/base2 in
turn, 10 rounds a cell, under `/tmp/rifty-heavy.lock`, load average 11–28 (shared machine, not
quiet). Medians ms; ratio = median of per-round ratios [IQR]:

| cell | base | head | head/base | base2/base |
|---|---|---|---|---|
| memory localhost · apply | 4180 | 1906 | 0.454 [0.446–0.467] | 1.040 |
| memory localhost · build | 5938 | 6164 | 0.995 [0.969–1.055] | 1.045 |
| memory localhost · total | 10408 | 8387 | 0.779 [0.765–0.809] | 1.031 |
| OPFS localhost · apply | 5750 | 3425 | 0.592 [0.568–0.599] | 1.007 |
| OPFS localhost · build | 6238 | 6282 | 1.006 [1.000–1.009] | 1.000 |
| OPFS localhost · total | 12604 | 10028 | 0.791 [0.787–0.815] | 1.004 |
| memory fast-4g · apply | 17039 | 14197 | 0.851 [0.815–0.863] | 1.003 |
| memory fast-4g · build | 7085 | 7147 | 0.991 [0.979–1.015] | 0.998 |
| memory fast-4g · total | 25972 | 23042 | 0.897 [0.867–0.913] | 0.991 |
| OPFS fast-4g · apply | 19473 | 16398 | 0.846 [0.732–0.884] | 1.046 |
| OPFS fast-4g · build | 7903 | 8902 | 0.986 [0.935–1.111] | 1.273 |
| OPFS fast-4g · total | 28876 | 27232 | 0.904 [0.756–0.939] | 1.274 |

Apply vs install on head, localhost, snapshot/install in turn, 10 rounds: memory 1860 vs 1831 ms,
0.994 [0.967–1.054]; OPFS 3811 vs 3904, 0.972 [0.853–1.145]. Build after either: 0.984 / 1.015.
On this machine apply is no longer slower than install in either storage.

## Question

Left open: (1) a quiet-machine reading of apply vs install (all of the above ran at load 11–28);
(2) where apply's remaining seconds go — the overlay's per-file work and progress IPC
(`workspace-archive-overlay.ts`, `opfs-drain-scheduler.ts`: the parallel no-COI apply PR), the OPFS
flush, the host copy (`activationSnapshot`, `no-coi-command-snapshot-transfer.md`); none is timed per
step. Owner: the epic (I3 names apply).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
- 2026-12-18 — bytes apply readings added; kept open for (1) and (2), not deleted: the loaded
  machine leaves the localhost parity unproven quiet.
