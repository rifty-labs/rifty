---
area: runtime-js
status: draft
title: Worker data-URL entries
created: 2026-07-19
why: Node runs data-URL Worker entries, while rifty rejects them by name
user_story: As a Node-program author spawning inline Worker code, I want a data-URL entry to run instead of a directed NotImplementedError.
blocked_by: []
sources: [Node 24.16 worker_threads]
code: [packages/runtime-js/src/builtins/worker_threads.ts]
---

## Context

PR #159 closes the shared constructor-validation boundary: path strings, URL
objects, argument types, cwd anchoring, error priority, and thread-id allocation
match Node. An `{ eval: true }` source runs as Node's `[worker eval]`, module syntax as `[eval1]`. The remaining gaps:

- Without a realm of its own (no SharedArrayBuffer or no kernel Worker) the constructor throws
  `NotImplementedError('worker_threads.Worker.eval.same-realm')`.
- `import()` built by `new Function` rejects with `module-loader.function-constructor-passed` (ADR-0641), in
  text an indirect `eval` compiles with the browser's error (`runtime-js/eval-text-import`).
- Silent: a `var` of a `'use strict'` source is no global property (Node runs a script, rifty an indirect `eval`).
- `new Worker(new URL('data:...'))` is accepted and allocates a thread like Node,
  then emits `NotImplementedError('worker_threads.Worker.data-url')` and exits 1.

Node 24.16 does not synchronously reject `.ts`, `.md`, or other extensions; entry
format/loading errors belong to execution, not constructor validation.
