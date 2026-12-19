---
area: distribution
status: draft
title: No-COI snapshot apply is no slower than npm install on OPFS localhost but undecided in memory (median 1.04 over 30 pairs, loaded machine); where its seconds go is not measured
created: 2026-12-18
why: the snapshot is the user's main route; it should be no slower than installing the same lockfile (I3), and in memory that is not shown
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/workers/no-coi-snapshot-application.ts, packages/workbench/src/glue/dep-snapshot.ts, packages/workbench/src/glue/dep-snapshot-application.ts, packages/workbench/src/glue/workspace-archive-overlay.ts]
---

## Context

Earlier readings (`pnpm bench:no-coi-build run`, 5 rounds): 9d48ac445, raw gzip archive, localhost
apply 3992 ms vs install 1590 (memory), 5187 vs 2945 (OPFS), ranges apart; 7bf3d9c83, Brotli, load
8→47, every pair overlapped (raw: perf/no-coi-build-times-{9d48ac445,7bf3d9c83}.json). On 9d48ac445,
fast-4g OPFS, `buildMs` after apply 6149 (6048–6292) vs 5759 (5716–5888) after install, ranges apart:
the snapshot route's build also fetches `no-coi-toolchain-install` and one chunk (`runBin` →
`prepareSavedToolchain`), 2 requests at 165 ms, which install fetched in its own step.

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
Both IQRs cross 1.05: by the README's rule, more pairs.

Review reading (de08745c8, same snapshot and procedure): base/head/base2 memory localhost, load
49–56: apply head/base 0.405 [0.307–0.463], base2/base 1.080; OPFS fast-4g, load 12–39: apply 0.841
[0.804–0.860], base2/base 0.957 [0.924–0.988]; build 1.039 [0.897–1.075] (crosses 1.05). Apply vs
install, load 12–22: OPFS 3772 vs 4255 ms, 0.893 [0.846–0.959], not slower; memory 30 pairs, 1.039
[0.991–1.121], apply the slower in 22: undecided, leaning slower. Raw pairs, both readings:
`reference/no-coi-apply-bytes-pairs.json`.

## Question

Left open: (1) in memory, is apply slower than install (median 1.04, all readings loaded, 11–56), and
can it be no slower; (2) where apply's seconds go — loading its own code (no installer since
the snapshot route's `@riftydev/npm-client/installed`), the whole fetch and Brotli decode, `sha256Identity`
of the TAR, parsing, the overlay's per-file work and progress IPC (`workspace-archive-overlay.ts`,
`opfs-drain-scheduler.ts`: the parallel no-COI apply PR), the OPFS flush, the host copy
(`activationSnapshot`, `no-coi-command-snapshot-transfer.md`); none is timed per step; (3) build
after apply vs after install on fast-4g (the 2 requests above). Owner: the epic (I3 names apply).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
- 2026-12-18 — bytes apply readings added; kept open for (1)–(3): OPFS localhost is not slower,
  memory is undecided.
