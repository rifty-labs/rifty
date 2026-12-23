---
area: distribution
status: draft
title: The generated esbuild runtime imports io's primitives at the next identity regeneration
created: 2026-12-23
why: the generated esbuild runtime still imports the `@riftydev/io` root and a build-time resolve keeps the workbench's assets from splitting io; moving the import changes install-artifact identity and needs a full re-bake (~49.8 MB), so it waits for the next regeneration
epic: no-coi-composable-sandbox
sources: [docs/adr/distribution/0620-no-coi-ready-does-not-wait-for-what-runs-a-program.md, docs/backlog/playground/baked-snapshot-regeneration.md]
code: [tools/shadow-registry/tools/generate-esbuild-runtime.ts, tools/shadow-registry/src/runtime/generated/esbuild-runtime.js, tools/publishing/build-workbench-assets.mjs, tools/checks/no-coi-start-streams.mjs, apps/playground/tools/bake-dep-snapshots.ts]
---

## Context

PR #1034 (S1) points io imports at `@riftydev/io/internal/primitives` where their closure takes no
stream value, except the generated esbuild runtime: its template line
(`inline-worker-startup/envelope-open`) takes `NotImplementedError` from the root. The runtime's sha
is part of install-artifact identity; moving the line turns `check:snapshot-artifact-drift` red
("run a full `pnpm snapshots:bake`"): typescript 19,380,866 + vite 12,279,615 + vite8 18,150,734 B
of committed blobs.

Left alone, the workbench's `dist/assets` split io there into a primitives and a streams chunk: each
COI realm's entry list one file more (kernel-worker 15 → 16, owner-worker 25 → 26, node-entry-main
21 → 22, dev-server 19 → 20, typescript 12 → 13). So `buildWorkbenchWorkerGraph` resolves that one
import to primitives (same binding): files per realm entry and stage equal base `103459e14`'s, byte
deltas those of a trial with the template moved and identity regenerated (`5976db412`, not merged);
no-COI rows unchanged. Until then the built assets resolve one specifier unlike the source text;
without the resolve `check:no-coi-start-streams` reds on the runtime. Evidence (outside the repo):
`capability-builds/review-1034-evidence/static-compare-shim.txt`,
`capability-builds/s1-evidence/merged/static-compare-genprim.txt`.

Trigger: the next install-artifact identity regeneration (any full re-bake). Then: move the template
line, delete the resolve (`generatedRuntimeIoPrimitives` in `tools/publishing/build-workbench-assets.mjs`),
`pnpm esbuild-runtime:generate && pnpm artifacts:generate`, re-bake with it.
