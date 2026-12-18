---
area: distribution
status: draft
title: Applying a dependency snapshot in no-COI took longer than npm install of the same lockfile on localhost
created: 2026-12-18
why: the snapshot is the user's main route; on localhost it was the slower way to the same node_modules
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/workers/no-coi-snapshot-application.ts, packages/workbench/src/glue/dep-snapshot.ts, packages/workbench/src/glue/dep-snapshot-application.ts]
---

## Context

`pnpm bench:no-coi-build run` (5 rounds), medians (min–max) ms, frozen snapshot.

9d48ac445, 2026-12-18, machine's load not recorded; the archive served as a raw gzip file (21918 KB,
no `Content-Encoding`):

| | localhost | fast-4g |
|---|---|---|
| memory · `applySnapshot` | 3992 (3935–7033) | 26641 (26433–27504) |
| memory · `install` (20773 KB tarballs + metadata) | 1590 (1581–1630) | 23013 (22991–23495) |
| OPFS · `applySnapshot` | 5187 (5065–5270) | 27545 (27484–28869) |
| OPFS · `install` | 2945 (2891–3115) | 24228 (24185–25251) |

7bf3d9c83, 2026-12-18, load average 8 at the start, 47 at the end; the archive served as
`packages/workbench/README.md` says (Brotli, 11905 KB, `Content-Encoding: br`):

| | localhost | fast-4g |
|---|---|---|
| memory · `applySnapshot` | 5592 (4670–9447) | 17380 (16661–28401) |
| memory · `install` | 2235 (1871–6094) | 25983 (23312–32964) |
| OPFS · `applySnapshot` | 7329 (6139–27571) | 19086 (18208–34717) |
| OPFS · `install` | 7335 (3501–10388) | 31056 (25144–43878) |

On the second reading every apply/install pair overlaps: no difference is shown. On fast-4g the
Brotli snapshot sends 8868 KB fewer than the tarballs (about 8.8 s at 1,012,500 B/s). On the first,
localhost apply took longer than install in both storages, ranges apart.

`buildMs` on 9d48ac445, fast-4g OPFS: 6149 (6048–6292) after apply, 5759 (5716–5888) after install,
ranges apart; memory overlaps. Build on the snapshot route also fetches `no-coi-toolchain-install`
and one chunk (`runBin` → `prepareSavedToolchain`), which the install route fetched during install:
2 requests at 165 ms each.

Apply fetches the snapshot whole (the browser decodes `Content-Encoding`; a raw gzip file is
gunzipped by the host `DecompressionStream`), hashes the decoded TAR (`sha256Identity`), parses it,
prepares the cache, writes the payload, flushes. Which step costs the time is not measured.

## Question

Where do applySnapshot's localhost seconds go, and can it be no slower than install of the same
lockfile? Owner: the epic (I3 names apply).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
