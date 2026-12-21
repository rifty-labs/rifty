---
area: distribution
status: draft
title: The no-COI worker fetches the zlib engine before ready; the snapshot route's build uses it only for gzip sizes
created: 2026-12-18
why: 97.5 KB min of the start set serves 4 async gzip calls at the end of vite build
epic: no-coi-composable-sandbox
sources: [tools/perf/no-coi-build/README.md]
code: [packages/runtime-js/src/builtins/zlib.ts, packages/runtime-js/src/builtins/process-streams.ts]
---

## Context

`pnpm bench:no-coi-build run --runs 0`, main 26ed5d4a3 + the snapshot route (branch
`t3/no-coi-build-snapshot-route`), 2026-12-18: `worker runtime-js/zlib-engine` is 97.5 KB min of
the bytes before ready, on both routes, also on 84b77f765 (main 99ea1ba5d + the route)
(`builtins/zlib.ts` imports `../zlib-engine/index.ts`
statically). A probe in a real snapshot-route run on f1ce974cf (temporary Proxy over the builtin's
exports, not committed; the snapshot then served as a raw gzip file): the snapshot decode calls no
`node:zlib` (the host `DecompressionStream`; Brotli with `Content-Encoding` is decoded by the browser,
`dep-snapshot.ts`, from the source, not the probe); `vite build`
calls `zlib.gzip(string, callback)` 4 times (its compressed-size report, which
`build.reportCompressedSize: false` turns off); no sync, deflate, brotli or stream use.

## Question

The engine in the bundle is ADR-0573's decision (node:zlib computed on every host). Can its bytes
leave the start set (fetched on first use) without making boot, apply or
build slower (I3), and is the move worth it against the goal's 20 KB bar? Owner: the epic.

## Decisions

- 2026-12-18 — captured from the bench PR; product code left alone there by its brief.
- 2026-12-19 — zlib is its own group (`t3/no-coi-zlib-group`): a no-COI set listing `zlibAbsent`
  runs no `vite build` of `project/`, `build.reportCompressedSize: false` or not: Vite 7.3.6 reads
  `gzip` as its reporter is created (`promisify(gzip)`, `chunks/config.js:5051`), exit 1, no `dist/`.
  Fetching the engine on first use stays the route for this project.
