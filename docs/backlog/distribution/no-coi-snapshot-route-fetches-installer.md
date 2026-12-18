---
area: distribution
status: draft
title: The no-COI snapshot route fetches the npm installer it never runs
created: 2026-12-18
why: the user's route (snapshot → vite build) is the one the frontend-build set is minimal for; installer bytes there are not the set's
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, docs/backlog/epics/no-coi-composable-sandbox/goal.md]
code: [packages/workbench/src/workers/no-coi-toolchain-install.ts, packages/workbench/src/workers/no-coi-toolchain-owner.ts, packages/npm-client/src/internal/index.ts]
---

## Context

`pnpm bench:no-coi-build run --runs 0` on main 26ed5d4a3 (+ the snapshot route, PR of branch
`t3/no-coi-build-snapshot-route`), 2026-12-18. Snapshot route: `applySnapshot` (frozen, no
registry configured) → `runBin vite build`; zero npm requests, `dist/` equal to Node's.

- After ready the worker fetches 185.1 KB min on this route; about 58.6 KB of it is npm-client's
  installer (`installer*.ts`, `linker`, `eddy-*`, `registry`, `unpacker`, `fetch-and-unpack`,
  `tarball-cache`, `bounded-fetch`, `overrides`, …) and `workbench/glue/registry-fetch.ts`
  (source-map attribution of the files fetched after ready). Install route: the same files.
- Import graph: `runBin`/`open`/`startBin` and `restoreActivation` call `prepareSavedToolchain`,
  which needs only `planShadowSubstitutionsFromLockfile`, but lives in
  `no-coi-toolchain-install.ts` beside `installToolchainPackages` and its static `install` +
  `createProxiedRegistryClient` imports. Its own entry, `@riftydev/npm-client/internal`,
  re-exports `installer-lockfile-reader` and `installer-lockfile-replay`, so some `installer*`
  files may be needed anyway. Not proven by taking anything out. The zlib engine fetched before
  ready: `no-coi-zlib-engine-before-ready.md`.

## Question

Which of the installer bytes fetched after ready does the snapshot route actually need, and what
keeps the rest off the route, with every no-COI spec unchanged (I4) and no slower boot/apply/build
(I3)? Owner: the epic's map item 2 or 5.

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
