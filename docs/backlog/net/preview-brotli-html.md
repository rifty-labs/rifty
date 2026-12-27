---
area: net
status: draft
title: The preview refuses an answer that its server sends to a page in Brotli or zstd
created: 2026-12-27
why: Found by the review of Brotli in node:zlib (ADR-0692). The page fails by name; rifty now has the decoder it lacked
user_story: As a developer whose server answers every request with prebuilt `.br` files, I want the preview to show the page, but today it shows a named `NotImplementedError` (`net.preview.ws-bridge-content-encoding`; `net.preview.content-encoding` since #1763)
sources: [docs/adr/runtime-js/0692-brotli-of-node-zlib-is-node-s-own-codec-in-a-file-the-first-stream-reads.md]
code: [packages/net/src/cross-realm/preview-html.ts, packages/net/src/cross-realm/preview-port.ts]
---

## Context

The preview puts its WebSocket bridge into `text/html`, so it decodes the body first: gzip and deflate, by the
browser's `DecompressionStream` (whether it takes Brotli in each measured browser is not checked). Any other
encoding is a named error. The
preview's requests carry no `accept-encoding`, so a server that negotiates (`compression`) answers plain; only
one that sends `br` whatever it was asked meets this. Read in the code, not run.

#1763 moves the decoding to `preview-coding.ts` and refuses any `br` or `zstd` answer to a page, not HTML alone.

`packages/net` may not import `runtime-js` (layer rule): the decoder would have to be handed to it.

## Challenge

challenge: 2026-12-27 — none (factual capture of a review finding)
