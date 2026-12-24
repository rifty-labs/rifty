---
area: net
status: draft
title: A server a `worker_threads` thread listens on refuses connections from the main thread
created: 2026-12-24
why: Node threads share the process's network, so the main thread reaches a server its thread started; in rifty the connect ends with `ECONNREFUSED`
sources: [Node v24.16.0 and Workbench COI probe 2026-12-24, review of PR 1240]
code: [packages/runtime-js/src/builtins/worker_threads-kernel.ts]
---

## Context

```js
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const http = require('node:http');
if (isMainThread) new Worker(__filename).on('message', (port) =>
  http.get({ host: '127.0.0.1', port }, (res) => res.on('data', (d) => { console.log(String(d)); process.exit(); })));
else {
  const server = http.createServer((_, res) => res.end('from thread'));
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
}
```

Node 24.16.0: `from thread`. Workbench terminal, main 834c67c13 and the ADR-0647 branch:
`connect ECONNREFUSED 127.0.0.1:49152`, exit 1. A server in a process the thread spawns is reached
(node-file row `worker-threads-child-of-a-thread`).

## Question

What a thread's `listen` should register as, its pid being its process's? Trigger: a program that runs
its server in a thread (a test server beside its client).
