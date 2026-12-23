# ADR 0640: Files a program's first use reads: one reader, one place, one override

Status: Accepted
Date: 2026-12-23

> TL;DR: `zlib.wasm` leaves the browser bundle and becomes a file the first compression reads, by the
> way ADR-0630 made for `node-crypto.wasm`. Both (and the next) share one reader, one place — beside
> the worker's files —, one override, `globalThis.__RIFTY_ASSETS_URL`, and one failure text.

## Context

The generic start bundle was 0.4–8 KB under its 511 KB gzip cap from PR to PR. Measured 2026-12-23
(main ba2779f46 + #1015, #1024, #1026, #1042): of what a start can do without, `zlib.wasm` as inline
base64 is the largest single piece, 35.1 KB gzip of 503.5 (generic), 35.7 of 563 (toolchain). Of 373
packages in 183 projects two call `zlib` while they load; nine real programs (Vite 8 dev among them)
never do. ADR-0573 §2 chose inline bytes when no file mechanism existed.

## Decision

1. `runtime-js/src/internal/asset-file.ts` reads every such file: a worker's synchronous request, or
   `readFileSync` in a Node-hosted runtime. A caller gives the name, the module that needs it, its
   sibling URL (`new URL('./<name>', import.meta.url)`, literal so bundlers emit the file) and what to
   make of the bytes.
2. One override for all: `__RIFTY_ASSETS_URL`, the directory. It replaces ADR-0630's
   `__RIFTY_NODE_CRYPTO_WASM_URL`, which no release had: a global per file grows an embedder's setup
   with each.
3. A file that does not come, is another (an HTML fallback) or is cut fails the call that needs it:
   `rifty: node:zlib could not load zlib.wasm (<url>): <reason>. Serve … there, or set …`. It is not
   kept: the next call reads again. No fallback engine.
4. `require('zlib')`, its constants and a stream object read nothing; the first write, `params`,
   `reset` or `crc32` does (ADR-0573's lazy point, unchanged). One compiled module per realm.
5. The isolate guest has no file to read and keeps the base64 module (`zlib-engine/index.ts`);
   `generate-zlib-wasm.mjs` writes both forms from one build, `--check` holds them equal.
6. An inlined `zlib.wasm` in a Workbench asset fails `check:esbuild-legacy-retirement`; the client
   bundle caps go down by what left.

Rejected: a promise-based load before a program starts (its cost returns to every start); passing a
compiled `Module` between workers (a channel for a sub-millisecond compile).
