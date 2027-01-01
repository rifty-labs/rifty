---
area: net
status: draft
title: "node:http client: a write is told done by a loop task, not as Node's corked socket tells it: later, in another async context"
created: 2026-12-28
why: "a tracer that reads AsyncLocalStorage in a request's write callback, a program that waits for the connection with setImmediate, or one that writes once more behind its end() sees another order, another store or an error Node does not give"
sources: [tools/node-parity-runner/cases/http/client-end-async-context.case.ts, tests/browser-unit/http-early-answer-keep-alive.fault.spec.ts, docs/public/compat/http.md]
code: [packages/net/src/http/client-request.ts, packages/net/src/http/client-connection.ts, packages/net/src/http/agent.ts]
---

## Context

2026-12-28, Node 24.16 (30 of 30 runs each), a request with `agent: false` to a server of the same process:

- `write('x', cb)` and `end()` in one turn on a connected socket, each in a store of its own: Node corks the
  turn, one `writev` goes out in `end()`, and `cb` runs in the store of `end()`. rifty: in that of `write()`.
- `write('x')`, then `setImmediate(() => S.run('ender', () => req.end()))` beside the request: Node has connected
  before that immediate, `'finish'` runs in `ender`. rifty connects a timer later: the request's store.

2027-01-01, Chromium (a tick and a task are one on the Node host), a connected socket; `tick` and `job` are the
program's own, queued behind the calls:

| program | Node | rifty |
|---|---|---|
| `write('a', cb)`; ticks 1, 2, 3, each queued by the one before | `tick 1, cb, tick 2, tick 3, job` | `tick 1, tick 2, tick 3, cb, job` |
| an ordinary request: `write('a', cb); end(endcb)` | `cb, finish, endcb, tick, job` | `tick, cb, finish, endcb, job` |

A keep-alive agent, the server's answer over while the request is not: `end()`, then a late `write('z')` in a tick. Node
tells `'finish'` a tick after `end()` and the late write is silent. rifty does where all there is left is that `end()`, the
request sent less than 64 KiB of body in all, and the answer says `Connection: keep-alive` and its length (C33,
`ClientRequest` `#toldByTick`). Node is silent in these too, rifty gives `ERR_STREAM_WRITE_AFTER_END`:

- `write('b'); end()` in the answer's `'end'`, as any write since the answer came;
- 64 KiB of body or more; from about 4 MiB that the server has not read Node gives the error too;
- a `net.Server`'s own answer that is kept alive without a `Connection` header;
- a `204` or `304` that gives no length.

Tried for C33 and dropped (branch history of PR #2257): a tick for every `end()` on a connected socket, then one for every
`end()` after the answer. Each brought more rows to Node and broke programs that were as Node:

| program | Node, rifty | told by a tick |
|---|---|---|
| `write(cb)` in one `AsyncLocalStorage` store or outside a domain, `end()` in another from `process.nextTick` | `cb` in the context of `write()` | in that of `end()` |
| `write('a')` without a callback or `flushHeaders()` before the connection, `end()` in the socket's `'connect'` | `tick, finish` | `finish, tick` |
| the late write above, 5 MB or more of body: the kernel has not taken it | `ERR_STREAM_WRITE_AFTER_END` | silent |
| the same after 256 `write()`s in chunks or 1025 with a `Content-Length` in the turn: one `writev` takes 1024 buffers | `ERR_STREAM_WRITE_AFTER_END` | silent |
| the same, the answer ended by its connection (no length, HTTP/1.0) | `ERR_STREAM_WRITE_AFTER_END` | silent |

## Question

Whether the socket's own state is worth having: the cork and its end (`_http_outgoing.js` `connectionCorkNT`), that the
connection still writes what was sent before it, and how much the socket took at once (`net/http-client-write-accounting`:
fetch does not tell). All or none: with one missing a program above breaks. The `setImmediate` row is the phase in
which a local connection completes (`runtime-js/loop-phase-of-current-turn`).
