---
area: runtime-js
status: draft
title: Same-realm children use their parent's HTTP and net stream classes
created: 2026-12-16
why: A child checking a request with instanceof Readable takes a different branch from Node. Its high water mark also misses these streams.
sources: [tools/node-parity-runner/cases/child_process/same-realm-stream-subclasses.case.ts, docs/adr/runtime-js/0458-read-the-realm-bound-node-process-registry-entry-uncached-in-io.md]
code: [packages/runtime-js/src/builtins/child_process-exec.ts, packages/net/src/http/request.ts, packages/net/src/http/client-socket.ts, packages/net/src/net.ts, packages/runtime-js/src/builtins/zlib.ts, packages/runtime-js/src/builtins/crypto-hash.ts]
---

## Context

Run `pnpm test:parity same-realm-stream-subclasses` with Linux Node 24.16.0.
Spawn a file child in-process. The table in the case pins constructor identity
and the readable high water mark after `setDefaultHighWaterMark(false, 23456)`.

| Stream | Node | main fe5552979 | #814 |
| --- | --- | --- | --- |
| HTTP request and response | local 23456 | local 23456 | root 65536 |
| net server socket | local 23456 | EventEmitter, no mark | root 65536 |
| gzip | local 23456 | local 23456 | root 65536 |
| Parent default after child exit | 65536 | 23456 | 65536 |

`createHash`/`createHmac` (#1080): `instanceof` the child's `Transform` is false; `pipeline` and iteration give Node's digests.
Browser zlib now uses the child core (#828). Its identity and marks match Node.
Without the override, all four marks on #814 equal Node's 65536.
The child's pipeline, finished, pipe, async iteration and addAbortSignal
match Node on all four objects, including decompressed bytes and ABORT_ERR.
In `child_process/same-realm-pipe-stdio`, piping HTTP and gzip in a child
`setImmediate` leaves both outputs open for a final write, as on Node and
main. [Direct HTTP callbacks](same-realm-child-async-throw-ownership.md#http-response-callbacks-and-child-output)
still lose that write.
The subclass case declares only identity and overridden defaults. Worker children
on Workbench and the SDK agree with Node on IncomingMessage.prototype
instanceof Readable (both stream-objects specs).

Owner runtime-js. Revisit all subclasses when loading builtins per process,
including the HTTP client shared by HTTPS and upgrade sockets.
The warning paths in fs-members, fs-filehandle and child_process-spawn-arguments
also read the cached process on main (ADR-0458). Check which process receives them.

Dedup checked the stream epic, child lifecycle and process shape items, traps
and declined concepts. None covers net subclass ownership.
