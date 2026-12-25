---
area: distribution
status: draft
title: "No-COI: `runBin` shares the page's realm, so a program and the page are told apart by guess"
created: 2026-12-25
why: "a server the page opens while a bin runs is taken for the bin's, holds it and closes with it; a bin that exits with a request open takes the page's `runtime.eval` state with the Worker"
user_story: "As an embedder on a page without cross-origin isolation, I want my `runtime.eval` server to outlive any `runBin`, as another process's does in Node, but today both run in one realm."
sources: [PR #1475 review rounds 2-5, probes 2026-12-25 in Chromium without COI beside Node 24.16.0]
code: [packages/net/src/builtins.ts, packages/workbench/src/workers/no-coi-program-core.ts, packages/runtime-js/src/ipc/no-coi-child-worker.ts]
---

## Context

`runBin` runs in place in the toolchain Worker, with the page's `runtime.eval`. `openProgramNet` tells
the bin's servers from the page's by what was open when the bin started. Nothing tells who calls
`listen()` later. Reproduction, the eval first, then the bins one after the other:

```js
// runtime.eval
const p = require('http').createServer((q, r) => {
  r.end('ok');
  if (!p.onceOnly) { p.onceOnly = true; p.close(() => p.listen(35181)); }
}).listen(35181);
// first.cjs
require('node:http').get('http://localhost:35181/', (r) => r.resume().on('end', () => {
  setTimeout(() => process.exitCode = 12, 300);
  setTimeout(() => process.exit(91), 1200).unref();
})).on('error', () => { process.exitCode = 23; });
// second.cjs
require('node:http').get('http://localhost:35181/', (r) =>
  r.resume().on('end', () => { process.exitCode = 17; })).on('error', () => { process.exitCode = 23; });
```

Node, the page's part as its own process: 12, 17; rifty 91, 23; before PR #1475 12, 17, when no
server held a bin.

## Next

Run the bin in a Worker of its own, as the owner's child processes: its end is then the realm's, and
the snapshot, `retire` for open requests and the timer and listener scopes of `runBin` go. To measure
first: the start of each run (in place 3 ms once warm), `writeStdin`, files not flushed yet, twins.
