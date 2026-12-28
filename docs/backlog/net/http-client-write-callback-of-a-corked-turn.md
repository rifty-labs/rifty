---
area: net
status: draft
title: "node:http client: the async context of a write ended in the same turn, and setImmediate before the connection"
created: 2026-12-28
why: "a tracer that reads AsyncLocalStorage in a request's write callback, or a program that waits for the connection with setImmediate, sees another order or store than on Node"
sources: [tools/node-parity-runner/cases/http/client-end-async-context.case.ts]
code: [packages/net/src/http/client-request.ts, packages/net/src/http/agent.ts]
---

## Context

2026-12-28, Node 24.16 (30 of 30 runs each), a request with `agent: false` to a server of the same process:

- `write('x', cb)` and `end()` in one turn on a connected socket, each in a store of its own: Node corks the
  turn, one `writev` goes out in `end()`, and `cb` runs in the store of `end()`. rifty: in that of `write()`.
- `write('x')`, then `setImmediate(() => S.run('ender', () => req.end()))` beside the request: Node has connected
  before that immediate, `'finish'` runs in `ender`. rifty connects a timer later: the request's store.
- `write('a', cb)` on a connected socket, the request destroyed at once: Node calls `cb` with the destroy's error or
  `ERR_STREAM_DESTROYED`, with `null` if the write had left (`end()`, `uncork()`). rifty: never calls it.
- `write('a', cb)` in the `'socket'` listener of a connection already secure (an agent that answers from `tls.connect`'s
  listener): Node's `cb` runs in the writer's store. rifty: in the request's, and with `EBADF` if it is destroyed at once.

## Question

One model answers all but the second: the cork of a tick (`_http_outgoing.js` `connectionCorkNT`), written on the branch
`t3/http-client-write-callbacks`; the second
is the phase in which a local connection completes (`runtime-js/loop-phase-of-current-turn`).
