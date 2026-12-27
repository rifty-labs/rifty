---
area: runtime-js
status: draft
title: `receiveMessageOnPort` on a port whose other end a message moved — a named throw, not Node's message
created: 2026-12-24
why: "`@babel/register` 8 (`npx babel-node file.js` of `@babel/node` 8) posts a fresh port with each request, waits in `Atomics.wait` and reads its own end; rifty's log (ADR-0653) exists only for a port of the constructor's `transferList`, so the program ends with `NotImplementedError('worker_threads.receiveMessageOnPort')`"
sources: [docs/adr/runtime-js/0653-receivemessageonport-reads-a-byte-log-beside-a-port-moved-at-construction.md, docs/public/compat/process.md]
code: [packages/runtime-js/src/internal/message-port-sync.ts, packages/runtime-js/src/builtins/worker_threads-transfer-list.ts]
---

## Context

`@babel/register` 8.1.8 `lib/index.js:101`: `const subChannel = new MessageChannel()`,
`worker.postMessage({ signal, port: subChannel.port1, … }, [subChannel.port1])`, `Atomics.wait`,
`receiveMessageOnPort(subChannel.port2)`: one pair per request, answered by one message. Node prints
the program's output. `@babel/node` 7.29.17 has no Worker and works. `@prettier/sync` 0.6.1 (through
`make-synchronized` 0.8.0) has the same shape and ends with the same throw.

2026-12-26, Chromium COI Workbench at `d6eca04747`: `npx babel-node -e "console.log([1,2].at(-1))"` prints `2`
in Node v24.16.0; rifty exits 1 with the throw, from `@babel/register/lib/index.js:111`. In the same project
`npx babel src --out-dir lib` and `npx gulp` work.

## Next

Owner runtime-js. Give the pair its log when `Worker#postMessage` lists the port, as the constructor
does; a row with the shape above and `npx babel-node` vs live Node first.
