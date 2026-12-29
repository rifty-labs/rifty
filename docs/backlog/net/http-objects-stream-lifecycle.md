---
area: net
status: draft
title: HTTP stream lifecycle gaps on requests and sockets
created: 2026-11-29
why: Client and upgrade sockets miss terminal events needed by proxies. The client's http objects are not on Node's class chain.
sources: [docs/backlog/runtime-js/reference/stream-core-consumer-guard-rows/README.md, docs/backlog/epics/node-streams-as-in-node/map.md]
code: [packages/net/src/http/server-socket.ts, packages/net/src/http/reply.ts, packages/net/src/http/server.ts, packages/net/src/http/request.ts, packages/net/src/http/upgrade-socket.ts, packages/net/src/http/registry-socket.ts]
---

## Context

Found by unit 8b's consumer rows (programs `packages/isolate-host/tests/fixtures/streams-scenario/g-http.cjs`,
`g-http-abort.cjs`, `g-http-upgrade.cjs`; a server and an `agent: false` client in one program). Node
v24.16.0 against rifty, main `d57f31f18`, in-process (parity runner, seeded process):

| row | Node | rifty |
|---|---|---|
| `pipeline(src, ClientRequest)`, then the response | `finish`, `close` | as Node (since `t3/http-client-response-shape`) |
| `req.socket` (`PortRegistrySocket`), client `req.socket`/`res.socket` (`ClientSocket`, an `EventEmitter`) | `finish`/`close`, `finished` → `ERR_STREAM_PREMATURE_CLOSE` | server: as Node without `finish` (ADR-0644); client: `'close'`/`'free'` as Node (client teardown matrix, PR #726), `finished` calls back with `null` (Node `ERR_STREAM_PREMATURE_CLOSE`) |
| `addAbortSignal` + abort on `req.socket` | `destroyed=true`, `ABORT_ERR`, `close` | as Node (ADR-0644) |
| `addAbortSignal` + abort on `ClientRequest` | `ABORT_ERR`, `close`; server `req close` | client as Node (since `t3/http-client-response-shape`); server sees nothing |
| upgrade: handshake + one frame through `Readable.pipe(socket)` | client gets the bytes, `'end'` | client gets no bytes, no `'end'` |
| upgrade: client `socket.destroy(err)` after the handshake | client `error`, `close`; server `'end'` | client the same; server gets no `'end'` |
| `res.write(big, () => res.destroy())`; the client reads nothing and destroys the response 50 ms later (PR #1782, 2026-12-27) | client: `'aborted'`, `'close'`; at 100 KB `'error'` `ECONNRESET` between them, from 1 MB none. Server's callback: no error up to 3 MB, `ECANCELED` at 8 MB | client: that `'error'` at every size; callback: never an error |
| class chain | a client's response is an `IncomingMessage` | the server's and `ClientRequest` as Node; a client's response `instanceof http.IncomingMessage` is `false` |

Other hosts: the rows' pins in unit 8b (isolate: `http` is loud, ADR-0557).

Scope: map `node-streams-as-in-node` §Out of scope names these objects as the next goal's candidates
(the user's «ок», 2026-11-25); this item is the owner of their 8b pins until then. Dedup:
`net/http-module-export-list` (missing exports), `net/net-framed-socket-*` (the `net` socket),
`net/preview-websocket-bridge` (preview WS proofs) — none covers these lifecycle rows.

A client request's `writableLength` counts its body only: fetch writes the head and the framing (Node counts them).
After an `uncork()` without its `cork()`, the next `cork()` reads `writableCorked` 0 on both; Node's socket then holds the writes until `end()`, rifty sends them.

`cork()` on a client request, what still differs (review of PR #1839, 2026-12-28; the ordinary pair with `end()` is
parity `http/client-request-cork`):
- `cork(); flushHeaders()`: Node holds the head until `uncork()`, rifty sends it at once; `write('0'); cork()` before the socket is assigned: Node holds `0` too;
- held writes and `req.socket.destroy(err)`: the callbacks get another error; `req.destroy(err)` inside `'socket'`: they are not called as in Node;
- the server is gone with writes held: Node `'error'`, then the callbacks; rifty the reverse;
- `writableLength` reads 0 right after a plain write on a connected socket, and after `uncork()` of a destroyed request; the second corked write in chunks before the socket answers otherwise;
- in chunks, the callback of an empty corked write comes in another order.
- the socket died with writes held: `writableLength` keeps counting them in chunks, and `writableNeedDrain` reads `true` after `end()`;
- a full corked write in chunks behind a head already sent: Node 24 gives no `'drain'` after `uncork()`, so a `pipe` stops there; rifty gives it.

A request that has sent nothing yet (`http.request()` alone, or `cork()` and a write) to a port nobody listens on: Node
emits `ECONNREFUSED` and `'close'`, rifty stays silent until the request sends (2026-12-28).
Tried on branch `t3/http-refused-unsent` (`dialPort`: the socket asks who has the port as it connects), not merged: three reviews in a row found a
live server refused. The cause: the exchange decides who answers as the request goes (`askPort`, `openUpgrade`), and the socket decided it once more,
earlier. In between the port changes hands, a `listen` is given up, headers make the request an upgrade. What would do: one decision, the exchange
connects and later sends on the way it found. Programs that must hold: no-COI, a `listen(p)` given up at once beside another process's server; inside
`listen(p, cb)` a request, then `server.close().listen(p)`; upgrade headers set 60 ms after the call, the server listening by its address alone;
`server.close()` in the socket's `'connect'` and a `listen` again 80 ms later; a request alone in its process.

`net.connect()` to an `http.Server` of the same process, `write(request, callback)`: Node calls back, then the server has
the request; rifty the reverse (2026-12-28). A `ClientRequest` that goes as bytes, so behind a program's own `connect`
with a `lookup`, has it too.

The socket matrix checks the installed Node core. `ClientRequest` matches all
26 operations. The HTTP and upgrade sockets extend Duplex. Raw writes and end
on the client's socket throw `NotImplementedError` (fetch owns the wire). See `net/ws-bridge-close` for upgrade teardown.

The `socket-edges.cjs` table (Node v24.16.0) covers two additional gaps:
- GET/POST client socket `end()` from `finish` or `res.close` throws `http.socket.end`.
- A framed server destroying before a response causes socket `error ECONNRESET`,
  `close` instead of socket `end`, `close` (Node reports the error on the request).

An `uncaughtException` handler of what a write callback of a response throws reads no store, Node's the
callback's (2026-12-24, PR #1027 review).

Write callbacks of a response, same review (Node v24.16.0):
- `res.write(300000 bytes, a); res.destroy(); res.write('x', b)` in one turn: Node calls `a`, then `b`,
  both with `ERR_STREAM_DESTROYED`; rifty `b`, then `a`;
- a client that leaves after the first `'data'` of a 300 000-byte write: Node calls back with no error
  (the kernel took it), rifty with `ECANCELED`; at 80 bytes and at 8 MB they agree;
- `process._exiting` set before the first write of a turn and cleared after it: the response holds the
  callbacks of its later writes until it is collected itself; each is still called once.

The timing rows in `socket-edges.cjs` call end or destroy synchronously,
from a tick, microtask, immediate or timer. Two differing live Node traces
are counted and excluded. `socket-edges.ts` records the remaining differences:
the bridge can end before a following immediate, and framed or upgrade
close can precede a timer or immediate that on Node ran first. The client
can start shutdown after an immediate queued by its own `end` listener.
A zero-delay timer queued after `end(frame, cb)` in an immediate can
beat shutdown on both hosts when the submitting turn runs long.

2026-12-16 — response subset for the 8c-b switch. Local disconnect, `res.destroy()`,
`addAbortSignal(signal, res)`, `pipe(res)` close and `pairWrite` now covered by
`g-http*` and the stream-object matrix. The server now discards unread GET and POST
bodies on finish. The client class chain
and socket rows remain here.

Post-header reset (`tests/integration/browser-stream-objects/pipe-lifecycle.cjs`).
On a streaming POST with the reply already started, server `res.destroy()`
aborts the reply and releases the socket. Node v24.16.0 also emits `ECONNRESET`
on the client request. The fetch body failure takes the FIN path through
`socketOnEnd` so only the reply reports the error. A paused
upload buffers a whole incoming chunk (262144 bytes in the probe, Node 130971
on Linux). Exact kernel buffering varies. Abort and close wait for resume
or a reply. A reply attempted after the fetch signal aborts fails at once.
Node can accept an initial write into the kernel before discovering the reset
(64 KiB succeeded on Linux). Both fail a longer pipeline with
`ERR_STREAM_PREMATURE_CLOSE` (see `response.cjs`, parked upload).

Paused upload boundary (2026-12-16, Node v24.16.0 loopback). A handler
pauses an unanswered POST. The client writes four 16 KiB chunks, ends
with one more byte in the same turn, then disconnects while paused.
Both Content-Length 65537 and chunked gave the same result.

| Before resume | Node | rifty (also main 650a7269c) |
|---|---|---|
| Buffered bytes and `req.complete` | 65537, true | 65536, false |
| Server on client disconnect | `aborted`, response `close`, request `error ECONNRESET`, request `close` | no `aborted` or `close` on request or response |

The last byte is still queued in the web stream. A speculative read could
take an arbitrarily large next chunk. With the suffix sent after the first
65536 bytes have filled the buffer, both runtimes wait for demand and
then deliver every byte (`response.cjs`, `heldSuffix`). With all bytes in
the message, both observe disconnect during pause. On a 65535-byte POST
the client error preceded server `aborted` on Node and followed it here.
The event order within each endpoint agrees.

Unanswered reply after server shutdown (2026-12-16, Node v24.16.0).
Pause a 65535-byte POST, register only terminal listeners, call
`server.close()`, drop the server, collect garbage and disconnect the
client. Node's connection keeps the server alive through request
`aborted`, response `close`, request `error ECONNRESET` and request
`close`. Here `close()` unregisters the port immediately. Once the
server is collected the exchange can disappear without any of those
events, leaving dispatch pending. Retire with a server shutdown that
waits for open exchanges. The listening-server control is
`tests/integration/browser-stream-objects/request-lifetime.mjs`.

Unfinished upload after a normal early reply (also main 650a7269c).
Dispatch a streaming POST, reply without reading it and leave the body
open. After response close, abort only the fetch Request's signal.
The pending read keeps the body locked. Throwing synchronously from
the handler also leaves the reader locked until a transport abort.
Retire when transport cancellation unlocks the reader exactly once.
Node v24.16.0 emitted no server request `aborted` after the early
reply on loopback. Reader cleanup must preserve that event sequence.

A reply the client's parser refuses (raw bytes on `req.socket`) after its head:
Node also emits the `HPE_*` error on the request, here only the response fails.
After `res.destroy(); res.write('x', cb)`, an unread request emits
`aborted` before `cb(ERR_STREAM_DESTROYED)` here and after it on Node.

A client request publishes nothing on `diagnostics_channel`: Node's `http.client.request.created`,
`.start`, `.error` and `http.client.response.finish` (2026-12-25), so Sentry opens no span for an
outgoing `http.request`. Over a socket of the program's own (ADR-0705) `.error` and
`http.client.response.finish` come, the other two do not. The server's three are Node's (parity `http/server-diagnostics-channels`).

An answer of 1 MB (`agent: false`) whose client reads it 400 ms late, the connection long closed: Node tells the response's `'end'`, then
the request's `'close'`; in one process rifty the other way round, the bytes came as one read there (2026-12-28; between two processes as Node).

## Next

Owner net; trigger: the next goal (Node's http objects as streams) or a consumer hitting a missing
`'close'`. RED first: the 8b rows.

## `ref()` and `unref()` of a request's socket: what is left (2026-12-29, reviews of `client-socket-ref`)

- `process.getActiveResourcesInfo()` during a request to the outside names two sockets, Node one; from a timer's callback after `unref()` Node still names its `Timeout`.
- `req.reusedSocket` of a keep-alive agent is always `false`: `net/http-client-socket-reuse`.
- Server and client in one process, both `unref()`ed: Node waits for the server's connection to close, rifty ends at once.
- An answer of 1 MB nobody reads holds rifty longer than Node (the same before `ref()` was there).
- On a Node host alone (the parity runner; both browser hosts deliver it all): `unref()`, then `end()` with 8 MB to a slow server outside:
  the program ends before the host's `fetch` has sent it. `fetch` does not tell when an upload is away.
- `unref()` with an upload over the window (2.5 MB) to a server that is busy: rifty ends when the server has read it, Node when the kernel has it.
