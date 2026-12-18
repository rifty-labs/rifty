---
area: distribution
status: draft
title: The no-COI snapshot route fetches the npm installer it never runs
created: 2026-12-18
why: the user's route (snapshot → vite build) is the one the frontend-build set is minimal for; installer bytes there are not the set's
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/glue/dep-snapshot.ts, packages/workbench/src/glue/dep-snapshot-application.ts, packages/workbench/src/glue/dep-snapshot-tar.ts, packages/npm-client/src/index.ts, packages/workbench/src/workers/no-coi-toolchain-install.ts]
---

## Context

`pnpm bench:no-coi-build run --runs 0` on main 26ed5d4a3 (+ the snapshot route, PR of branch
`t3/no-coi-build-snapshot-route`), 2026-12-18. Snapshot route: `applySnapshot` (frozen, no
registry configured) → `runBin vite build`; zero npm requests, `dist/` equal to Node's.

- After ready, 185.1 KB min are fetched on this route: worker 165.5, child 19.6. About 58.6 KB of
  the worker's is npm-client's installer (`installer*.ts`, `linker`, `eddy-*`, `registry`,
  `unpacker`, `fetch-and-unpack`, `tarball-cache`, `bounded-fetch`, `overrides`, …) and
  `workbench/glue/registry-fetch.ts` (source-map attribution of the files fetched after ready).
  Install route: the same files. The same bytes after ready on 84b77f765 (main 99ea1ba5d + the
  route).
- Who pulls it, from the worker bundle's chunks and the order they are fetched: `applySnapshot`'s
  own `import('./no-coi-snapshot-application.ts')`. Its chunk statically imports an 82.9 KB chunk
  (npm-client 49.0, shadow-registry 21.1), and through its imports the 37.9 KB chunk of
  `@riftydev/npm-client`'s root, all fetched before `runBin`. The apply path takes
  `TARBALL_CACHE_ROOT`, `computeIntegrity`, `tarballCachePath` and more from that
  root (`dep-snapshot.ts`, `dep-snapshot-application.ts`, `dep-snapshot-tar.ts`). `runBin` →
  `prepareSavedToolchain` (`no-coi-toolchain-install.ts`) adds only its own 1.4 KB and 1.0 KB.
  Which installer files the route needs is not proven by taking anything out. The zlib engine
  fetched before ready: `no-coi-zlib-engine-before-ready.md`.

## Question

Which of the installer bytes fetched after ready does the snapshot route actually need, and what
keeps the rest off the route, with every no-COI spec unchanged (I4) and no slower boot/apply/build
(I3)? Owner: the epic's map item 2 or 5.

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
