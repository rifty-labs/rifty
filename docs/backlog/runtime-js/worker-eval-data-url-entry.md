---
area: runtime-js
status: draft
title: Worker data-URL entries, and ES module or TypeScript source in an eval Worker
created: 2026-07-19
why: Node runs data-URL Worker entries and ES module or TypeScript eval source, while rifty rejects them by name
user_story: As a Node-program author spawning inline Worker code, I want a data-URL entry or an `import` in eval source to run instead of a directed NotImplementedError.
blocked_by: []
sources: [Node 24.16 worker_threads]
code: [packages/runtime-js/src/builtins/worker_threads.ts]
---

## Context

PR #159 closes the shared constructor-validation boundary: path strings, URL
objects, argument types, cwd anchoring, error priority, and thread-id allocation
match Node. A CommonJS `{ eval: true }` source runs as Node's `[worker eval]`. The remaining gaps:

- `new Worker(source, { eval: true })` with ES module syntax emits
  `NotImplementedError('worker_threads.Worker.eval.module')` and exits 1 (with a port in its
  `transferList`, `new Worker` throws it: `make-synchronous` 3 waits next); TypeScript source
  stops at `runtime-js.node-eval-typescript-context`, as `node -e` does
  (`runtime-js/node-cli-typescript-eval-context`). `node -e` runs ES module source on the browser
  hosts since 2026-12-23 (`importNodeEvalModule`): the way for a Worker too.
- Without a realm of its own (no SharedArrayBuffer or no kernel Worker) the constructor throws
  `NotImplementedError('worker_threads.Worker.eval.same-realm')`.
- `import()` built by `new Function` rejects with `module-loader.function-constructor-passed` (ADR-0641), in
  text an indirect `eval` compiles with the browser's error (`runtime-js/eval-text-import`).
- Silent: a `var` of a `'use strict'` source is no global property (Node runs a script, rifty an indirect `eval`).
- `new Worker(new URL('data:...'))` is accepted and allocates a thread like Node,
  then emits `NotImplementedError('worker_threads.Worker.data-url')` and exits 1.

Node 24.16 does not synchronously reject `.ts`, `.md`, or other extensions; entry
format/loading errors belong to execution, not constructor validation.
