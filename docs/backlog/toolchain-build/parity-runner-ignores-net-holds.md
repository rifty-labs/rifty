---
area: toolchain-build
status: draft
title: "The parity runner ends a program that only `net` keeps alive"
created: 2026-12-29
why: a case with a server that listens, or an idle connection, stops in the middle, its files gone, unless it keeps a timer
sources: ["PR #2009", tools/node-parity-runner/cases/tls/connection.case.ts]
code: [tools/node-parity-runner/src/run-in-rifty.ts]
---

## Context

`runInRifty` drains by `drainProgramEntry(entry, { capMs, now })` without `hasRef`. The hosts give it net's
`portsHoldLoop` (`no-coi-child-worker.ts`), so there a server holds its process. The program:

```js
const net = require('net'), fs = require('fs');
const s = net.createServer();
s.listen('n.sock', () => setTimeout(() => { console.log(fs.existsSync('n.sock')); s.close(); }, 300).unref());
```

Node 24.16.0 prints `true`, the runner `false`: the program was over, its socket's file removed.
Cases go round it by a `setInterval` they clear at the end.

## Next

Pass `portsHoldLoop` and see which cases then never end: those lean on the early end.
