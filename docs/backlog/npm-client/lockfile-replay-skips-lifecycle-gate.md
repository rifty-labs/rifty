---
area: npm-client
status: draft
title: An optional package for another `os` (fsevents) is installed
created: 2026-11-29
why: `fsevents@2.3.3` (`os: darwin`) is fetched from npm's lock and without one; npm on Linux omits it
sources: [tools/perf/child-fs/scenario-lock.json, tests/no-coi/fixtures/frontend-build-snapshot.ts]
code: [packages/npm-client/src/installer-lockfile-replay.ts, packages/npm-client/src/installer-sources.ts, packages/npm-client/src/installer-walk.ts]
---

## Context

`assertNativeSupported` (`native-gate.ts`) returns early without `cpu`, so an `os`-only constraint is admitted
(ADR-0051: `os` is soft). Its script (`node-gyp rebuild`) runs since ADR-0649 and fails, and the package leaves as
any optional one does. `npm ci` of the same lock on Linux (Node 24.16): no `node_modules/fsevents`, no request.

Observed 2026-12-19 (PR #944 review): a dependency snapshot baked over the real registry gains it (6 files, 173,224 B,
gzip archive +23,456 B); `vite build` unchanged.

## Next

Admission by `os` as npm on Linux, on every path. npm's own Arborist does it: PR #1410.
