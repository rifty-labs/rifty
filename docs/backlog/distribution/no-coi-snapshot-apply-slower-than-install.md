---
area: distribution
status: draft
title: Applying a raw-gzip dependency snapshot in no-COI took longer than npm install of the same lockfile on localhost; the Brotli route is not measured quietly
created: 2026-12-18
why: the snapshot is the user's main route; served as a raw gzip file it was the slower way to the same node_modules on localhost, and the documented Brotli delivery has only a reading under heavy load
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/workers/no-coi-snapshot-application.ts, packages/workbench/src/glue/dep-snapshot.ts, packages/workbench/src/glue/dep-snapshot-application.ts]
---

## Context

`pnpm bench:no-coi-build run` (5 rounds), medians (min–max) ms, frozen snapshot.

9d48ac445, 2026-12-18 (raw: perf/no-coi-build-times-9d48ac445.json), machine's load not recorded; the
archive served as a raw gzip file (21918 KB, no `Content-Encoding`):

| | localhost | fast-4g |
|---|---|---|
| memory · `applySnapshot` | 3992 (3935–7033) | 26641 (26433–27504) |
| memory · `install` (20773 KB tarballs + metadata) | 1590 (1581–1630) | 23013 (22991–23495) |
| OPFS · `applySnapshot` | 5187 (5065–5270) | 27545 (27484–28869) |
| OPFS · `install` | 2945 (2891–3115) | 24228 (24185–25251) |

7bf3d9c83, 2026-12-18 (raw: perf/no-coi-build-times-7bf3d9c83.json), load average 8 at the start, 47
at the end; the archive served as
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

Apply loads its own code first (`no-coi-snapshot-application` and the installer chunks it imports,
`no-coi-snapshot-route-fetches-installer.md`: network requests on fast-4g; install loads the same
installer chunks inside its own step), fetches the snapshot
whole (the browser decodes `Content-Encoding`; a raw gzip file is gunzipped by the host
`DecompressionStream`), hashes the decoded TAR (`sha256Identity`), parses it, prepares the cache,
writes the payload, flushes, and copies the project's files to the host (`activationSnapshot`; the
install route pays the same copy, `no-coi-command-snapshot-transfer.md`). Which step costs the time
is not measured.

## Question

On a quiet machine, is apply of the Brotli snapshot slower than install of the same lockfile; where
do its seconds go, and can it be no slower? Owner: the epic (I3 names apply).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
