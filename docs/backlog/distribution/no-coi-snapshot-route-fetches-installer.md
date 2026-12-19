---
area: distribution
status: draft
title: No-COI twin preparation still loads installer files; keeping the installer off the snapshot route split npm-client into more files
created: 2026-12-18
why: the snapshot route (apply, a saved open, runBin/startBin, restore) no longer fetches installer files, except twin preparation on a twin trigger; the npm-client dist split that made it possible costs the install route 4 requests and the COI owner's eager graph 1
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, tests/integration/fixtures/no-coi-packed-toolchain-consumer/measure-bundles.mjs, tests/integration/no-coi-install-browser-proof.mjs]
code: [packages/workbench/src/workers/no-coi-twin-preparation.ts, packages/npm-client/src/internal/index.ts, packages/npm-client/src/installed.ts, packages/npm-client/tsup.config.ts]
---

## Context

The snapshot route reads the installed tree through `@riftydev/npm-client/installed`; the packed
consumer guard (`measure-bundles.mjs` `snapshotRoute` / `installer`, asserted in
`no-coi-install-browser-proof.mjs`) fails if an installer file comes back on its static closure,
or on a saved open, runBin and restore at run time. Left:

- **Twin preparation.** On a Node launch with a browser-twin trigger (esbuild, rollup or
  lightningcss in npm's hidden lock `node_modules/.package-lock.json`, or `esbuild/bin/esbuild` as
  the entry), `no-coi-twin-preparation.ts` imports `@riftydev/npm-client/internal` and
  `loadTwinDelivery()` before it checks for a registry. A dynamic import keeps every export of
  `internal.js`, so this fetches the `installer-lockfile-reader` / `installer-lockfile-replay` /
  `shadow-shims` / `shadow/install-result` chunk, which twin preparation never calls, and twin
  delivery's `bounded-fetch` / `unpacker` / `tarball-cache` chunk, which only acquisition needs.
  With a registry configured it also imports `glue/registry-fetch.ts`, and with it the root
  entry's registry client: acquisition, legitimately. Measured on the packed consumer (branch head
  0ce370d05): a saved open + runBin with `{"packages":{"node_modules/esbuild":{"version":"0.28.2"}}}`
  as the hidden lock and no registry exits 7 as without it and fetches 4 files the guard counts as
  installer (`twin-delivery` and 3 chunks holding the code above and `internal.js`'s own). Rifty's own install and
  its snapshot producer write no hidden lock: the bench's frozen snapshot has none, and on its
  `vite build` no realm fetched twin delivery or `internal.js` (neither trigger fired, in the
  owner or for a child). A tree npm itself installed, or a snapshot that carries its hidden lock,
  does reach it. Neither guard sees it: the static closure skips dynamic imports, the run-time
  row's bin has no trigger.
- **Install route** (`pnpm bench:no-coi-build run --runs 0`, ec542f32d → the branch head): until
  built 42 → 46 files, 1918.4 → 1918.5 KB min, 630.0 → 630.8 KB gzip; `installed.js` (re-exports
  only) is a file of its own.
- **COI owner** (esbuild of the published `@riftydev/workbench/owner-worker`, splitting): eager graph
  6 → 7 files, +365 B min, +865 B gzip. The new file is npm-client's `bounded-fetch` / `unpacker` /
  `tarball-cache` / `semaphore` dist chunk: the same code, now apart from the chunk it shared before.

## Question

(1) Can twin preparation take the catalogue without the installer-lockfile chunk, and twin
delivery's acquisition only when a registry can deliver, with the run-time row extended by a
trigger? (2) Can npm-client's `dist/` get back to main's file counts on the install route and the
COI owner without the installer returning to the snapshot route (for example one shared chunk per
reach set), and is the cost measurable on fast-4g? Owner: the epic (map item 5).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
- 2026-12-19 — the snapshot route, restore included, lost the installer (branch
  `t3/no-coi-snapshot-route-no-installer`); rewritten to what is left, twin preparation found in
  its review.
