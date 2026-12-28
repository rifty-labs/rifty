---
area: playground
status: draft
title: A tab opened before a deploy is not told to reload when a first-use file is gone
created: 2026-12-28
why: The error names the file and gives advice for whoever hosts rifty; the person at the page has to guess that a reload helps.
sources: [docs/adr/runtime-js/0640-files-a-program-s-first-use-reads-one-reader-one-place-one-override.md, docs/public/hosting-netlify.md]
code: [packages/runtime-js/src/internal/asset-file.ts, apps/playground/public/_redirects]
---

## Context

PR #1945 names the files a worker reads on first use by content. A tab opened before a deploy that first needs one after
it asks for the old name, and the host's SPA fallback answers `index.html` with 200. The program gets, in its terminal:

```
rifty: node:zlib could not load zlib.wasm (https://…/assets/zlib-kNPV0x0M.wasm): <why the page is not wasm>. Serve @riftydev/runtime-js/zlib.wasm there, or set globalThis.__RIFTY_ASSETS_URL in the worker to the directory that has it
```

A reload fixes it. A page chunk not loaded before the deploy fails the same way.

## Question

Who says it: the page, once it knows its version is gone (for chunks too), or this text? The text is the SDK's, where the
advice for the host is right.
