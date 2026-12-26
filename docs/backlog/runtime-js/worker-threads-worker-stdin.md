---
area: runtime-js
status: draft
title: "`new Worker(…, { stdin: true })` is refused, so `ava` runs no test"
created: 2026-12-27
why: "ava 8 starts each test file in a Worker with `stdin: true`; rifty throws before the thread starts"
user_story: As a developer whose package is tested with ava, I want `npx ava` to run the tests as in Node, but today it ends in an internal error
sources: [ADR-0449, docs/public/compat/modules.md, "ecosystem survey 2026-12-26 at d6eca04747, Chromium COI Workbench"]
code: [packages/runtime-js/src/builtins/worker_threads-launch.ts]
---

## Context

```js
const w = new Worker(
  'process.stdin.on("data", d => require("worker_threads").parentPort.postMessage(String(d)))',
  { eval: true, stdin: true });
w.on('message', (m) => { console.log(m); w.terminate(); });
w.stdin.end('hi');
```

Node v24.16.0 prints `hi`. rifty: `NotImplementedError: Not implemented: worker_threads.Worker.stdin (a
parent-to-worker stdin stream is not carried)`.

`npx ava a.test.mjs`, ava 8.6.1: the tests pass in Node; rifty exits 1 with `✘ Internal error` and the same
text from `ava/lib/fork.js:23` (`createWorker`). What stops ava behind it is not known.

ADR-0449 left the stream out by name; vitest's workers do not ask for it. Dedup:
`worker-threads-ignored-options` lists the options dropped in silence, not this one.
