---
area: net
status: draft
title: "node:http client: a write is told done behind the turn's ticks, not as Node's socket tells it: later, in another async context, and a late write after an early answer fails"
created: 2026-12-28
why: "a program that writes to a request once more behind its end(), after the server's early answer on a keep-alive agent, gets ERR_STREAM_WRITE_AFTER_END in the browser (uncaught without a listener) where Node is silent; a tracer that reads AsyncLocalStorage in a write callback, or a program that waits for the connection with setImmediate, sees another order or store than on Node"
sources: [docs/backlog/net/reference/http-client-late-write/README.md, tools/node-parity-runner/cases/http/client-end-async-context.case.ts, docs/public/compat/http.md]
code: [packages/net/src/http/client-connection.ts, packages/net/src/http/client-request.ts, packages/net/src/http/agent.ts]
---

## Context

2026-12-28, Node 24.16 (30 of 30 runs each), a request with `agent: false` to a server of the same process:

- `write('x', cb)` and `end()` in one turn on a connected socket, each in a store of its own: Node corks the
  turn, one `writev` goes out in `end()`, and `cb` runs in the store of `end()`. rifty: in that of `write()`.
- `write('x')`, then `setImmediate(() => S.run('ender', () => req.end()))` beside the request: Node has connected
  before that immediate, `'finish'` runs in `ender`. rifty connects a timer later: the request's store.

### A late write after an early answer (C33)

2027-01-01, Chromium against Node 24.16 (`reference/http-client-late-write/`; on the Node host a tick and a task are one, and
nothing shows). The server answers before the upload's end without `Connection: close`, the agent is `keepAlive: true`; in the
answer's `'end'` the program calls `req.end()`, then from a tick or a promise job `req.write('z')` or `req.end('z')`.

- Node: `'finish'` a tick after `end()`, the request is let go with it (`responseKeepAlive`), the late write is silent.
- rifty: `SocketWrites.add` tells `'finish'` by `deferTask`, behind that tick: `ERR_STREAM_WRITE_AFTER_END` on the request, without
  a listener the process ends with 1. Of 1280 rows 80 fail so, 280 more have `'finish'` behind the answer's `'close'`.
  With `Connection: close` all 640 are as Node. `end()` in `'response'`, the answer come whole: the same
  error, Node gives none; its body still to come: Node gives the error too. No real program that writes so is known.

An ordinary request on a connected socket, `tick` and `job` the program's own, queued behind the calls:

| program | Node | rifty |
|---|---|---|
| `write('a', cb)`; ticks 1, 2, 3, each queued by the one before | `tick 1, cb, tick 2, tick 3, job` | `tick 1, tick 2, tick 3, cb, job` |
| `write('a', cb); end(endcb)` | `cb, finish, endcb, tick, job` | `tick, cb, finish, endcb, job` |

Telling `end()` by a tick brings all 360 rows to Node. Tried three times in PR #2257, each under a narrower condition, not merged:
each broke a program that is as Node now. Node's own condition is that its socket took every byte at once, and rifty has no such
state. What a change must keep (the late write here is `write('z')` from a tick; `end('z')` from a promise job is silent on rifty in
7 of the 12 rows of 5 MB where Node gives the error, 8 MB the same):

| program | Node, rifty now | `end()` told by a tick |
|---|---|---|
| `write(cb)` in one `AsyncLocalStorage` store, or out of a domain, `end()` in another from `process.nextTick` | `cb` in the context of `write()` | in that of `end()`; a domain catches what `cb` throws |
| `write('a')` without a callback, or `flushHeaders()`, before the connection; `end()` in the socket's `'connect'` | `tick, finish` | `finish, tick` |
| the late write, 5 MB or more of body that the server has not taken yet (the kernel took about 4 MiB) | `ERR_STREAM_WRITE_AFTER_END` | silent |
| the late write, 256 `write()`s in chunks or 1025 with a `Content-Length` in the turn of `end()`: one `writev` takes 1024 buffers | `ERR_STREAM_WRITE_AFTER_END` | silent |
| the late write, 1000 `write()`s in chunks before the answer, 1000 bytes in all: the rest of them still waits | `ERR_STREAM_WRITE_AFTER_END` | silent |
| the late write, the answer ended by its connection (no length, HTTP/1.0) | `ERR_STREAM_WRITE_AFTER_END` | silent |
| `write('b', cb)` from a tick that a promise job queued, the answer on its way; `end()` in its `'end'` | `cb` is told (rifty: behind `'response'`) | never: the request is let go first |

## Question

Whether the socket's own state is worth having: the cork and its end (`_http_outgoing.js` `connectionCorkNT`), that what was sent
before is still on its way (the connection, a `writev` taken in part), and how much the kernel took
(`net/http-client-write-accounting`: fetch does not tell). With one missing a program of the table breaks: a
condition on the request in place of that state was tried three times and is ruled out. What would show a fourth try right is a generated
matrix, not programs found one by one: the number of small writes before the answer and since, the body's size, where each `write()`
and `end()` runs and in whose context, how the answer ends. Its rows now: `reference/http-client-late-write/`. The `setImmediate` row is
the phase in which a local connection completes (`runtime-js/loop-phase-of-current-turn`).
