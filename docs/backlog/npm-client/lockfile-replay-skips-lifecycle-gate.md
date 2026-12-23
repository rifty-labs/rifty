---
area: npm-client
status: draft
title: A plain `npm install` over a lock skips the lifecycle gate
created: 2026-11-29
why: a plain `npm install` replaying a lock installs a package whose install script neither runs nor throws; `npm ci` and lock-less resolve refuse it by name
sources: [tools/perf/child-fs/scenario-lock.json, tests/no-coi/fixtures/frontend-build-snapshot.ts]
code: [packages/npm-client/src/installer-lockfile-replay.ts, packages/npm-client/src/installer-sources.ts, packages/npm-client/src/installer-walk.ts]
---

## Context

Observed 2026-11-29 (CI-main red fix). `install` (Memory VFS, `runtimeTier`
`coi`/`no-coi`/omitted) replaying `tools/perf/child-fs/scenario-lock.json`
(npm 11.13 lock; `node_modules/fsevents` `optional: true`, `os: ["darwin"]`,
no `cpu`, `hasInstallScript: true`) writes `node_modules/fsevents` 2.3.3. Its
manifest declares `install: node-gyp rebuild`.

- `npm ci` of the same lock on linux (Node 24.16): no `node_modules/fsevents`
  (fsevents is darwin-only; npm's skip reason not separately probed).
- rifty lock-less resolve of the same manifest: no `fsevents`, but not by `os`.
  `assertNativeSupported` (`native-gate.ts`) returns early without
  `cpu`, so an `os`-only constraint is admitted on both paths (ADR-0051: `os` is
  soft). The drop comes from `assertNoLifecycleScripts(…,
  REGISTRY_TARBALL_LIFECYCLE_SCRIPTS)` (`installer-sources.ts:511`,
  `NotImplementedError('npm-client.lifecycle.install')`) on an optional edge,
  caught and warned by the optional loop (`installer-walk.ts:535-543`). Run
  (`runtimeTier: 'coi'`) warns three times, e.g. `optional dependency
  fsevents@~2.3.3 of vite could not be installed: Not implemented:
  npm-client.lifecycle.install` (also via `rollup`, `@rollup/wasm-node`).
- Replay never reaches that lifecycle gate: fsevents is installed without the
  throw and without running the script.

The lock's other `hasInstallScript` entry, `esbuild` (`postinstall`), is
shadow-substituted, so its script is out of the question here. No user-visible
failure observed (Vite 7 build count and bytes unaffected).

Observed 2026-12-19 (PR #944 review): the dependency snapshot producer
(`produceDependencySnapshot`, profile `frozen`) replaying
`tests/integration/fixtures/registry/vite-trees/vite7-npm/package-lock.json` fetches the
`fsevents` 2.3.3 tarball. Served from the real registry (SRI = lock's), the snapshot payload
gains `node_modules/fsevents` (6 files, 173,224 B, of them a 163,626 B native binary); gzip
archive 6,115,012 → 6,138,468 B (+23,456 B), another `snapshotId`, `vite build` `dist`
unchanged. Measured twice, independently, by serving the registry tarball from the PR's baker
(`tests/no-coi/fixtures/frontend-build-snapshot.ts`, which answers 404 for it). Not this item:
the `@napi-rs/lzma-linux-x64-gnu` packument read is no lock entry (an optional of the
substituted `@rollup/wasm-node`), needed to learn its `cpu`, then skipped, 0 B (ADR-0586
allowlist).

Dedup: `postinstall-scripts` owns running lifecycle scripts and states registry
tarball hooks throw — this is the replay path not reaching that gate;
`lockfile-fast-path-failed-optionals` = failed optionals, not this gate; no ADR
§Declined row names either.

## Settled 2026-12-23

Optional packages are admitted by `os` as npm on Linux admits them, on both paths (ADR-0051
correction), so `fsevents` is not installed from a lock either. `npm ci` without
`--ignore-scripts` refuses an entry with `hasInstallScript`.

## Question

What is left: plain `npm install` over a lock. A refusal there breaks projects that install today;
running the script (`postinstall-scripts`) answers it. Owner: npm-client maintainer.
