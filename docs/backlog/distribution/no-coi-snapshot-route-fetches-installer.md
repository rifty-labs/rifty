---
area: distribution
status: draft
title: No-COI restore still fetches the npm installer; the install route is split into more files
created: 2026-12-18
why: the installer left the snapshot route (apply, a saved open, runBin); restore after sandbox.restart() still fetches it, and the split that made that possible costs the install route requests
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md, tests/integration/no-coi-install-browser-proof.mjs, tests/integration/fixtures/no-coi-packed-toolchain-consumer/measure-bundles.mjs]
code: [packages/workbench/src/workers/no-coi-toolchain-owner.ts, packages/npm-client/src/installed.ts, tools/publishing/sync-publish-config.mjs]
---

## Context

The snapshot route reads the installed tree through `@riftydev/npm-client/installed` and no longer
fetches installer files. The packed consumer guard (`measure-bundles.mjs` `snapshotRoute` /
`installer`, asserted in `no-coi-install-browser-proof.mjs`) fails if one comes back. Two things
are left:

- **Restore.** `restoreActivation` (`no-coi-toolchain-owner.ts`) still loads
  `no-coi-toolchain-install.ts`, and with it the installer, though it only runs
  `prepareSavedToolchain`. The packed proof pins this: `installLoad` must be fetched once on
  `restore`, and aborting it must fail restore (`no-coi-install-browser-proof.mjs`). Taking
  restore off the installer means changing that proof.
- **Install route requests.** The consumer bundler (esbuild splitting, file level) puts the
  npm-client dist chunks shared by apply and install into separate files from the installer-only
  ones, and `installed.js` (re-exports only) becomes an empty file of its own. Static route
  closure (`tools/perf/no-coi-build/consumer/worker.ts`, esbuild of the published dist): install
  route 16 → 20 files, 186009 → 186194 B min, 62590 → 63505 gzip (main b404014ed → PR head).

## Question

(1) Should restore stop fetching the installer, with the packed proof's `restore` case rewritten to
pin the saved-toolchain entry instead? (2) Can the install route get back to main's file count
without the installer returning to the snapshot route (for example one shared chunk per reach set
in npm-client's tsup output), and is +4 requests / +0.9 KB gzip an I3/I6 cost on fast-4g? Owner:
the epic (map item 5).

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
- 2026-12-19 — the snapshot route lost the installer (branch `t3/no-coi-snapshot-route-no-installer`);
  rewritten to what is left.
