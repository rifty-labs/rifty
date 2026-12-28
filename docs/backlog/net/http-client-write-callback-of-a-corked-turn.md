---
area: net
status: draft
title: "node:http client: a write's callback when its request ends or is destroyed in the same turn, and setImmediate before the connection"
created: 2026-12-28
why: "a program that destroys a request in the turn of a write, or a tracer that reads AsyncLocalStorage in the write's callback, sees another order, error or store than on Node; ordinary uploads do not"
sources: [tools/node-parity-runner/cases/http/client-end-async-context.case.ts]
code: [packages/net/src/http/client-request.ts, packages/net/src/http/client-connection.ts, packages/net/src/http/client-socket.ts, packages/net/src/http/agent.ts]
---

## Context

2026-12-28, Node 24.16, `POST`, `agent: false`, a server of the same process, `main` 91b9ae1e0f. `w(x)` = `req.write(x, cb)`.

The defect that matters: `cb` is never called when `destroy()` comes in the turn of `write(cb)` on a connected socket.

```js
const req = http.request({ port, method: 'POST', agent: false }).on('error', () => {});
req.on('socket', (s) => s.on('connect', () => {
  req.write('a', (err) => console.log('cb', err.message)); // Node: cb stop; rifty: silence
  req.destroy(new Error('stop'));
}));
```

On a connected socket (`'connect'` listener), Node → rifty:

- `w(a); req.destroy(stop)`, also `socket.destroy(stop)`: `cb(stop)`, `'error'`, `'close'` → `cb` never called; without an
  error `ERR_STREAM_DESTROYED`. The same after `write(x)` without a callback, and with `cork(); w(a); uncork()` before it.
- `w(a); end(); destroy(stop)`, `w(a); req.uncork(); destroy()`, `w(a); socket.uncork(); destroy()`: `cb(null)`, the write had left → never called.
- `process.nextTick(() => req.destroy()); w(a)`: `cb(ERR_STREAM_DESTROYED)` → never called. The tick queued after `w(a)`: it runs
  before `cb(null)` → after.
- `w(a); req.cork()`, destroyed 10 ms later: `cb(stop)`, the message's cork holds the socket's → `cb(null)`. With `Content-Length: 2`
  and `w(b)` under that cork: `a`, `b` both `stop`, in order → `a` `null`, `b` `stop`.
- 8 MiB: `w; end; destroy(stop)`: `'error'`, `cb(ECANCELED)`, `'close'`, no `'finish'` → `'finish'`, `cb` never called. (Up to 3 MiB
  the kernel takes it: `cb(null)`, `'finish'`.)
- `w(x)` and `end()` in one turn, each in a store of its own: one `writev` goes out in `end()`, `cb` runs in its store → in that of `write()`.

Around the connection:

- `write('x')`, then `setImmediate(() => S.run('ender', () => req.end()))` beside the request: Node has connected before that
  immediate, `'finish'` runs in `ender` → a timer later, the request's store.
- `w(a)` before it, `req.destroy()` in a `'connect'` listener: `cb(ERR_SOCKET_CLOSED)` before `'error'` →
  `ERR_SOCKET_CLOSED_BEFORE_CONNECTION` after `'close'`.
- `createConnection: (o) => net.connect(o.port, o.host)`, `w(a); destroy(stop)` in `'connect'`: `cb(stop)`, `'error'`, `'close'` →
  `ERR_SOCKET_CLOSED_BEFORE_CONNECTION` after `'close'`.
- `w(a)` in the `'socket'` listener of a connection already secure (an agent that answers from `tls.connect`'s listener):
  the writer's store → the request's, `EBADF` if destroyed at once.

Not hit by ordinary programs: 93 steps against live Node (`pipeline` with an early answer, a cut, a `signal`; awaited writes; got 11,
axios 1, form-data 4, superagent 10, node-fetch 2, needle 3, request 2, make-fetch-happen 15, follow-redirects 1; 20 B and 4 MiB;
cancel, timeout, redirect) differ in no write's callback but the destroy at `'connect'` above. Not run: `https`.

## Question

Whether it is worth replacing the path of every request body. One model answers all but the `setImmediate` (that is
`runtime-js/loop-phase-of-current-turn`): the request writes through the writable side of its socket, as Node does — cork, order of
ticks, errors of what is buffered are the stream's. A list of callbacks beside the body does not: tried, it lost bytes
(`write(a, () => write(b)); queueMicrotask(() => req.end())` must send `ab`: `cb` runs in a tick, ahead of microtasks).
