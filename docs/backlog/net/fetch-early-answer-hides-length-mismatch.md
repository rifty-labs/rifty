---
area: net
status: draft
title: "A streamed `fetch` upload past its `content-length` succeeds where the server answered first"
created: 2026-12-25
why: "Node rejects `UND_ERR_REQ_CONTENT_LENGTH_MISMATCH`; here a program with a wrong length can get the answer and not learn of its mistake"
sources: ["PR #1029 review, 2026-12-25: Node v24.16.0, Chromium"]
code: [packages/runtime-js/src/builtins/fetch/dispatcher.ts]
---

## Context

`content-length: 4`, a `ReadableStream` that gives `abcd` and, 100 microtasks or a timer turn later, `e`; the server
answers without reading. Both servers get `abcd`. In Node the client looks at `e` before the socket brings the
answer; a loopback answer takes no I/O here and can be complete first. With the surplus at once, or a server
that reads the upload, rifty rejects as Node.
