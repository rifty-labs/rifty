---
area: distribution
status: draft
title: Keeping the installer off the no-COI snapshot route split npm-client into more files on the install route and the COI owner
created: 2026-12-18
why: the snapshot route (apply, a saved open, runBin/startBin, restore) no longer fetches installer files; the npm-client dist split that made it possible costs the install route 4 requests and the COI owner's eager graph 1
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, tests/integration/fixtures/no-coi-packed-toolchain-consumer/measure-bundles.mjs]
code: [packages/npm-client/src/installed.ts, packages/npm-client/tsup.config.ts]
---

## Context

The snapshot route reads the installed tree through `@riftydev/npm-client/installed`; the packed
consumer guard (`measure-bundles.mjs` `snapshotRoute` / `installer`, asserted in
`no-coi-install-browser-proof.mjs`) fails if an installer file comes back. The third tsup entry
changes how npm-client's `dist/` is chunked, and a consumer bundler splitting by file keeps those
chunks:

- **Install route** (`pnpm bench:no-coi-build run --runs 0`, ec542f32d → the branch head): until
  built 42 → 46 files, 1918.4 → 1918.5 KB min, 630.0 → 630.8 KB gzip; `installed.js` (re-exports
  only) is a file of its own.
- **COI owner** (esbuild of the published `@riftydev/workbench/owner-worker`, splitting): eager graph
  6 → 7 files, +365 B min, +865 B gzip. The new file is npm-client's `bounded-fetch` / `unpacker` /
  `tarball-cache` / `semaphore` dist chunk: the same code, now apart from the chunk it shared before.

## Question

Can npm-client's `dist/` get back to main's file counts on both without the installer returning
to the snapshot route (for example one shared chunk per reach set), and is the cost measurable
on fast-4g? Owner: the epic (map item 5).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
- 2026-12-19 — the snapshot route, restore included, lost the installer (branch
  `t3/no-coi-snapshot-route-no-installer`); rewritten to what is left.
