---
area: distribution
status: draft
title: The generated esbuild runtime imports io's primitives at the next identity regeneration
created: 2026-12-23
why: the generated esbuild runtime still imports the `@riftydev/io` root, so in the workbench's prebuilt assets the five COI realms load io as two files; moving it changes install-artifact identity and needs a full re-bake (~49.8 MB), so it waits for the next regeneration
epic: no-coi-composable-sandbox
sources: [docs/adr/distribution/0620-no-coi-ready-does-not-wait-for-what-runs-a-program.md, docs/backlog/playground/baked-snapshot-regeneration.md]
code: [tools/shadow-registry/tools/generate-esbuild-runtime.ts, tools/shadow-registry/src/runtime/generated/esbuild-runtime.js, tools/publishing/build-workbench-assets.mjs, tools/checks/no-coi-start-streams.mjs, apps/playground/tools/bake-dep-snapshots.ts]
---

## Context

PR #1034 (S1) points the no-COI worker graph's io imports at `@riftydev/io/internal/primitives`
where their closure takes no stream value, except the generated esbuild runtime: its template line
(`inline-worker-startup/envelope-open`) takes `NotImplementedError` from the root. The
runtime's sha is part of install-artifact identity; moving the line turns
`check:snapshot-artifact-drift` red ("run a full `pnpm snapshots:bake`"): typescript 19,380,866
+ vite 12,279,615 + vite8 18,150,734 B of committed blobs.

Kept on the root, in `packages/workbench/dist/assets` esbuild splits io into a primitives
chunk and a streams chunk; each COI realm's entry list gains one file
(base `103459e14` → `9c4ceadab`):

| realm | files | bytes |
|---|---|---|
| kernel-worker | 15 → 16 | +439 |
| owner-worker | 25 → 26 | +805 |
| node-entry-main | 21 → 22 | +590 |
| dev-server | 19 → 20 | +576 |
| typescript | 12 → 13 | +394 |

The owner realm at start (kernel-worker ∪ owner-worker) 29 → 30 files, +919 B / +1069 gzip;
COI owner start not slower (no inspector, 10 quiet pairs, memory 0.997, OPFS 1.002). A host
bundling its own COI graph from `dist` gets no split.

Trial with the template on primitives and the runtime, manifest and identity regenerated
(`5976db412`, not merged): files per COI realm entry equal base's, no-COI rows unchanged.
Evidence (outside the repo): `capability-builds/s1-evidence/merged/static-compare-genprim.txt`,
`session-S6.out`, `session-S8.out`.

Trigger: the next install-artifact identity regeneration (any full re-bake). Then: move the
template line and drop `GENERATED` in `tools/checks/no-coi-start-streams.mjs`,
`pnpm esbuild-runtime:generate && pnpm artifacts:generate`, re-bake with it; the COI realms'
entry lists return to base's.
