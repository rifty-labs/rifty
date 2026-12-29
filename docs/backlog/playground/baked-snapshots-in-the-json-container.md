---
area: playground
status: draft
title: The playground's baked snapshots still ship as base64 JSON; the tar.gz the page already reads is 21–27 % smaller
created: 2026-12-28
why: The first open of the Vite 7 starter waits 5.0 of its 7.7 s at 20 Mbit/s for this file; about 1.0 s of that is the container.
user_story: As a developer opening an instant starter for the first time, I want the page to download no more than the project needs, but today each file in the snapshot is base64 inside JSON.
sources: [docs/adr/distribution/0386-publish-deterministic-dependency-snapshot-archives.md, docs/adr/playground/0346-baked-dependency-snapshots-carry-replay-tarball-cache.md, docs/backlog/playground/snapshot-carries-substituted-bytes-twice.md, docs/backlog/playground/baked-snapshot-regeneration.md]
code: [apps/playground/tools/bake-dep-snapshots.ts, packages/workbench/src/glue/dep-snapshot.ts]
---

## Context

`fetchDepSnapshotBytes` takes either container by its first byte; `serializeDepSnapshotTar` writes the tar. Only the bake
still calls `serializeDepSnapshot`. A change is the bake, three assets, their names and `baked-snapshot-identities.json`
(sha256 of the decoded bytes).

Bytes, gzip -9, measured 2026-12-28 on the committed assets:

| starter | JSON (shipped) | tar.gz | tar.gz without `tarballCache` (rejected below) |
|---|---|---|---|
| Vite 7 | 12 287 643 | 9 737 123 (−21 %) | 5 990 742 |
| Vite 8 | 18 154 441 | 13 529 250 (−25 %) | 9 710 416 |
| TypeScript | 19 388 937 | 14 116 937 (−27 %) | 10 370 575 |

```bash
pnpm exec tsx --input-type=module -e "
import { readFileSync } from 'node:fs'; import { gunzipSync, gzipSync } from 'node:zlib';
const { parseDepSnapshot, serializeDepSnapshotTar } = await import('./packages/workbench/src/glue/dep-snapshot.ts');
for (const n of ['vite', 'vite8', 'typescript']) {
  const gz = readFileSync('apps/playground/public/snapshots/' + n + '-node-modules.json.gz');
  const snapshot = parseDepSnapshot(gunzipSync(gz).toString());
  const size = (s) => gzipSync(serializeDepSnapshotTar(s), { level: 9 }).length;
  console.log(n, gz.length, size(snapshot), size({ ...snapshot, tarballCache: { ...snapshot.tarballCache, files: [] } }));
}"
```

Vite 7 saves 1.0 s at 20 Mbit/s and 0.2 s at 100 by size; the open itself is not measured with the tar. Unpack and apply
take 0.5 s today; whether the tar changes that is not measured either.

## Decisions

- 2026-12-28 — rejected: dropping `tarballCache` to save 3.7 MB more. `npm install` in an opened starter must work with no
  network (ADR-0346).

## Question

Bake the tar now, or with the next re-bake? Each re-bake adds these files to git history
(`playground/baked-snapshot-regeneration`).
