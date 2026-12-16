---
area: net
status: draft
title: net.Socket is not a stream.Duplex, and constructing one prints a deprecated-alias warning Node does not
created: 2026-11-30
why: code that checks `instanceof stream.Duplex`, pipes a `net.Socket` through Node's stream functions, or reads a program's stderr gets rifty's EventEmitter and an extra line
sources: [docs/backlog/runtime-js/reference/stream-core-consumer-guard-rows/README.md]
code: [packages/net/src/net.ts]
---

## Context

Found by unit 8b's consumer rows (`g-class-chain.cjs` rows «net.Socket», `g-net-server.cjs` row
«new net.Socket()»), against live Node v24.16.0 — Node's side 300 of 300 sequential and 300
of 300 at 16 in parallel per stdin kind, rifty's one outcome in 50 of 50 runs per host (8b branch, 2026-11-30):

- Node: `net.Socket.prototype instanceof stream.Duplex` true, `new net.Socket()` true, `isReadable`/
  `isWritable` true; stderr empty.
- rifty (Workbench, SDK): `HttpFramedSocket` is an `EventEmitter`: `instanceof stream.Duplex` false,
  `isReadable`/`isWritable` now true on an open socket; construction prints `[rifty/net] net.Socket is a deprecated alias …`
  on stderr.

The socket matrix (`tests/integration/browser-stream-objects.test.ts`) checks
both cores. Framed writes call back. An unconnected write returns false, calls
back with `ERR_SOCKET_CLOSED`, then emits error and close. Both pipelines
deliver that error. Socket async iteration still throws.

Hand-written core pins until the generated core switch:
- `finishedOnFinish` completes on just the writable half.
- `pairWrite` on an unconnected socket calls back with the error. Node emits
  the duplex error without calling back.
- `pipeInto` waits for source end. With one chunk Node reaches end and reports
  the unhandled socket error. The old pipe absorbs the error and leaves the
  source paused after write returned false. A second destination can stall.
  `socket-program.cjs` observes the actual socket error on both cores.

## Next

Owner net; trigger: a guest that tests or pipes a `net.Socket` as a stream. RED first: the 8b rows.
