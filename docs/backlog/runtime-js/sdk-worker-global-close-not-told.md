---
area: runtime-js
status: draft
title: "`globalThis.close()` ends the SDK Worker without a toolchain and the host is not told"
created: 2027-01-02
why: A program that calls it leaves the embedder's next `runtime.eval`, and sometimes the calling one, without an answer for ever
sources: [docs/public/compat/process.md, docs/backlog/runtime-js/reference/sdk-worker-async-error-has-no-owner/main-and-node.json]
code: [packages/runtime-js/src/runtime-worker.ts, packages/runtime-js/src/worker-entry.ts]
---

## Context

The Worker's global is the browser's, so `close()` is the Worker's own (Node has none: `TypeError`). Chromium 148, main
`5910f7eec2`, `spawnRuntime` with `worker-entry.ts`, 5 runs each, all alike; no answer = none in 2.5 s
([main-and-node.json](reference/sdk-worker-async-error-has-no-owner/main-and-node.json), rows `globalThis.close() …`, `close() …`,
`fs write, then close()`):

| evaluation 1, then `console.log('alive')` | evaluation 1 | evaluation 2 | host `exit` |
|---|---|---|---|
| `console.log('pre'); globalThis.close();` | `pre`, `ok: true` | no answer | none |
| `setTimeout(() => globalThis.close(), 0);` | `ok: true` | no answer | none |
| `console.log('pre'); globalThis.close(); await new Promise((r) => setTimeout(r, 10)); console.log('post');` | `pre`, no answer | no answer | none |
| `require('fs').writeFileSync('/a', 'a'); globalThis.close();` | no answer | no answer | none |

## Question

Is `close()` the guest's to call in this Worker, and if so, what does the host tell the embedder when it is.
