---
area: distribution
status: draft
title: "@riftydev/isolate-guest has no export subpath for brotli.wasm"
created: 2026-12-27
why: Found by the review of Brotli in node:zlib (ADR-0692)
user_story: As an embedder with a bridge of my own, I want to resolve `brotli.wasm` for `asset(name)` by a package path, but today I find it only as the neighbour of `@riftydev/isolate-guest/guest.js`
sources: [docs/adr/runtime-js/0692-brotli-of-node-zlib-is-node-s-own-codec-in-a-file-the-first-stream-reads.md, docs/adr/distribution/0558-export-the-isolate-guest-bundle-and-bridge-contract-as-an-unstable-package.md]
code: [packages/isolate-guest/package.json, packages/isolate-guest/src/contract.ts, tools/publishing/sync-publish-config.mjs]
---

## Context

`createHostBridge` serves the file from the package's `dist`. A bridge that implements `asset(name)` itself has the list
of names (`GUEST_ASSETS`) and no path: `exports` has `.` and `./guest.js` only. `runtime-js` exports its copy as
`@riftydev/runtime-js/brotli.wasm`. No embedder asked.

## Challenge

challenge: 2026-12-27 — none (factual capture of a review finding)
