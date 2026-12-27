---
area: runtime-js
status: draft
title: node:zlib zstd members are loud NotImplementedError on every host; Node v24.16.0 has them
created: 2026-11-25
why: Deferred out of goal node-zlib-on-every-host by the manager's decision (the user delegated it); Brotli, deferred with it, is delivered (ADR-0692). Recorded so the gap stays explicit, with what delivering it would take
sources: [docs/backlog/runtime-js/reference/zlib-brotli-zstd-probe/results/z1-brotli-zstd.txt, docs/backlog/epics/node-zlib-on-every-host/goal.md, docs/public/compat/zlib.md]
code: [packages/runtime-js/src/builtins/zlib.ts, packages/isolate-guest/src/guest/node-streams.ts]
---

## Context

`zstdCompress*`, `zstdDecompress*`, `createZstd*`, `ZstdCompress` and `ZstdDecompress` throw
`NotImplementedError` on every host: at the call in browsers (`zlib-ceiling-reasons.test.ts`), at the handle,
after Node's option validation, in the isolate guest (`zlib-programs.test.ts` `gaps.js`). The callback forms
throw at the call where Node calls back. `constants.ZSTD_*` are Node's.

No program that needs it was found: servers and clients of the Brotli probe (ADR-0692 Context) offer or take
`br` and `gzip` first.

Route: as Brotli. `deps/zstd` by `tools/publishing/generate-zlib-wasm.mjs` into a file of its own
(ADR-0640, the isolate's `asset(name)`), Node's `ZstdCompressContext` and `ZstdDecompressContext` as two more
contexts of `zlib-engine/handle.ts`. Measured 2026-12-26, encoder and decoder: `-Oz` 274 291 B, 90 KB gzip;
`-O2` 409 787 B, 113 KB gzip. Bytes and speed not checked.

## Challenge

challenge: 2026-11-25 — none (factual capture of a deferred scope)
