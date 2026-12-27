---
area: net
status: draft
title: The preview refuses an answer that its server sends to a page in Brotli or zstd
created: 2026-12-27
why: Found by the review of Brotli in node:zlib (ADR-0692). The page fails by name; rifty now has the decoder it lacked
user_story: As a developer whose server answers every request with prebuilt `.br` files, I want the preview to show the page, but today it shows a named `NotImplementedError` (`net.preview.content-encoding`)
sources: [docs/adr/runtime-js/0692-brotli-of-node-zlib-is-node-s-own-codec-in-a-file-the-first-stream-reads.md]
code: [packages/net/src/cross-realm/preview-coding.ts, packages/net/src/cross-realm/preview-port.ts]
---

## Context

Chromium decodes no answer of a service worker, so the preview does (`preview-coding.ts`): gzip and deflate, by the
browser's `DecompressionStream`, which in Chromium 148 has neither `br` nor `zstd`. An answer to a page in one of
those, of any type, is a 502 that names the coding (`tests/browser-unit/preview-coded.spec.ts`). The page's own
`httpGet` gets it as it came, HTML apart. The preview's requests carry no `accept-encoding`, so a server that
negotiates (`compression`) answers plain; only one that sends `br` whatever it was asked meets this.

`packages/net` may not import `runtime-js` (layer rule): the decoder would have to be handed to it.

## Challenge

challenge: 2026-12-27 — none (factual capture of a review finding)
