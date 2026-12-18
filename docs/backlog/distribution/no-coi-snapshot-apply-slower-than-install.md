---
area: distribution
status: draft
title: Applying a dependency snapshot in no-COI takes longer than npm install of the same lockfile
created: 2026-12-18
why: the snapshot is the user's main route; it is the slower way to the same node_modules
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/workers/no-coi-snapshot-application.ts, packages/workbench/src/glue/dep-snapshot.ts, packages/workbench/src/glue/dep-snapshot-application.ts]
---

## Context

`pnpm bench:no-coi-build run` (5 rounds), 9d48ac445 (main 26ed5d4a3 + the snapshot route), 2026-12-18,
machine's load not recorded; medians (min–max) ms:

| | localhost | fast-4g |
|---|---|---|
| memory · `applySnapshot` (frozen, 21918 KB gzip) | 3992 (3935–7033) | 26641 (26433–27504) |
| memory · `install` (20773 KB tarballs + metadata) | 1590 (1581–1630) | 23013 (22991–23495) |
| OPFS · `applySnapshot` | 5187 (5065–5270) | 27545 (27484–28869) |
| OPFS · `install` | 2945 (2891–3115) | 24228 (24185–25251) |

Both routes then build in the same time and give Node's `dist/`. The snapshot is fetched whole, then
hashed (`sha256Identity`), gunzipped by the host `DecompressionStream`, tar-decoded and written;
which of these steps costs the time is not measured.

## Question

Where do applySnapshot's localhost seconds go, and can it be no slower than install of the same
lockfile? Owner: the epic (I3 names apply).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
