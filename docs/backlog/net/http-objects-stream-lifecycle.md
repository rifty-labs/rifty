---
area: net
status: draft
title: HTTP stream lifecycle gaps on requests and sockets
created: 2026-11-29
why: Request and upgrade sockets miss terminal events needed by Express and proxies. Outgoing HTTP objects lack the Stream class chain.
sources: [docs/backlog/runtime-js/reference/stream-core-consumer-guard-rows/README.md, docs/backlog/epics/node-streams-as-in-node/map.md]
code: [packages/net/src/http/response.ts, packages/net/src/http/server.ts, packages/net/src/http/request.ts, packages/net/src/http/upgrade-socket.ts, packages/net/src/http/registry-socket.ts]
---

## Context

Found by unit 8b's consumer rows (programs `packages/isolate-host/tests/fixtures/streams-scenario/g-http.cjs`,
`g-http-abort.cjs`, `g-http-upgrade.cjs`; a server and an `agent: false` client in one program). Node
v24.16.0 against rifty, main `d57f31f18`, in-process (parity runner, seeded process):

| row | Node | rifty |
|---|---|---|
| client `res.destroy()` mid-body: server `res` | `close writableFinished=false` | no `'close'` (row `TIMEOUT`) |
| `pipeline(src, ClientRequest)`, then the response | `finish`, `close` | as Node (since `t3/http-client-response-shape`) |
| `Readable.pipe(res)` | `finish`, `close` | `finish`, no `'close'` |
| a GET `req` nobody reads, after `res.end()` | `end`, `close` (Node dumps it) | no `'end'`/`'close'`; `finished(req)` never calls back |
| `req.socket` (`PortRegistrySocket`), client `req.socket`/`res.socket` (`ClientSocket`, an `EventEmitter`) | `finish`/`close`, `finished` → `ERR_STREAM_PREMATURE_CLOSE` | server: as Node without `finish` (ADR-0644); client: `'close'`/`'free'` as Node (client teardown matrix, PR #726), `finished` calls back with `null` (Node `ERR_STREAM_PREMATURE_CLOSE`) |
| `addAbortSignal` + abort on `res` | `destroyed=true`, `close`, client `ECONNRESET` | uncaught `TypeError: stream.destroy is not a function`; client `200` |
| `addAbortSignal` + abort on `req.socket` | `destroyed=true`, `ABORT_ERR`, `close` | as Node (ADR-0644) |
| `http.ServerResponse.call(this, req)` (light-my-request: `fastify.inject()`, fastify 5.12.10) | runs: a constructor function | `TypeError: Class constructor ServerResponse cannot be invoked without 'new'` |
| `addAbortSignal` + abort on `ClientRequest` | `ABORT_ERR`, `close`; server `req close` | client as Node (since `t3/http-client-response-shape`); server sees nothing |
| server `res.destroy()` / `res.destroy(err)` (2026-12-09, PR #726 review) | socket destroyed, `'close'` | `ServerResponse` has no `destroy` (`TypeError`) |
| upgrade: handshake + one frame through `Readable.pipe(socket)` | client gets the bytes, `'end'` | client gets no bytes, no `'end'` |
| upgrade: client `socket.destroy(err)` after the handshake | client `error`, `close`; server `'end'` | client the same; server gets no `'end'` |
| class chain | `instanceof Stream`, `isWritable` true | `EventEmitter`: `instanceof Stream` false, `isWritable` null |

Other hosts: the rows' pins in unit 8b (isolate: `http` is loud, ADR-0557).

Scope: map `node-streams-as-in-node` §Out of scope names these objects as the next goal's candidates
(the user's «ок», 2026-11-25); this item is the owner of their 8b pins until then. Dedup:
`net/http-module-export-list` (missing exports), `net/net-framed-socket-*` (the `net` socket),
`net/preview-websocket-bridge` (preview WS proofs) — none covers these lifecycle rows.

The client request's missing Writable/Stream members (`closed`, `cork`, `errored`, `uncork`,
`writableCorked`, `writableHighWaterMark`, `writableLength`, `writableNeedDrain`, `writableObjectMode`) are declared under this item in parity `http/client-member-names` (PR #726).

PR-1 browser stream-object matrix (2026-12-11, `tests/integration/browser-stream-objects.test.ts`,
in-process vs live Node v24.16.0):
- `ServerResponse.write(chunk)` (`response.ts:259`) ignores its callback argument: `Duplex.from({ readable, writable: res }).write('D', cb)` hangs (`does not settle`) at PR-1 (Node: `cb null`).

The socket matrix checks the installed Node core. `ClientRequest` matches all
26 operations. The HTTP and upgrade sockets extend Duplex. A raw
socket write after a response started still throws `NotImplementedError`
(fetch owns the wire; ADR-0644). See `net/ws-bridge-close` for upgrade teardown.

The `socket-edges.cjs` table (Node v24.16.0) covers two additional gaps:
- GET/POST socket `end()` from `finish` or `res.close` still throws `http.socket.end`.
- A framed server destroying before a response causes socket `error ECONNRESET`,
  `close` instead of socket `end`, `close` (Node reports the error on the request).

A write callback of a response that throws after `end()`, with an `uncaughtException` handler that
closes the connections (2026-12-24, PR #1027 review): Node emits the response's `'close'`, rifty does
not (`'finish'` never comes, and `'close'` waits for it); the handler reads no store, Node's the callback's.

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
bodies on finish. The outgoing message class chain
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

Three `ServerResponse` differences from Node v24.16.0 remain. Shadowing
a two-byte `Uint8Array`'s `length` with 1 throws `RangeError` here and
3 adds a zero byte. Node sends both bytes unchanged. A boxed
`Object('hex')` encoding works here but Node throws `ERR_UNKNOWN_ENCODING`.
After `res.destroy(); res.write('x', cb)`, an unread request emits
`aborted` before `cb(ERR_STREAM_DESTROYED)` here and after it on Node.

Registry client listener exceptions (2026-12-17, #847, 852ac6b).
A caller parsing HTTP bytes in a flowing `data` listener throws. The registry
socket's Fetch rejection handler catches that guest exception and destroys the
socket with it. Revisit with net's stream delivery or a client relying on
`uncaughtException`. Node 24.16.0 prints `native uncaught`, then `rifty socket error`.

```sh
node --import tsx --input-type=module <<'JS'
import {createServer} from 'node:http';
import native from 'node:net';
import {net,installHttpRegistry} from './packages/net/src/index.ts';
const server=createServer((req,res)=>res.end('ok'));
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
installHttpRegistry(JSON.stringify({origin:'http://registry.test',base:'http://127.0.0.1:'+port}));
for(const name of ['native','rifty']){
  const s=name==='native'?native.connect(port,'127.0.0.1'):net.connect(80,'registry.test');
  const boom=Error('data listener');
  const thrown=e=>{if(e!==boom)throw e;console.log(name,'uncaught');s.destroy()};
  process.once('uncaughtException',thrown);
  s.on('error',e=>{if(e!==boom)throw e;console.log(name,'socket error')});
  s.once('data',()=>{throw boom});
  s.write('GET / HTTP/1.1\r\nHost: registry.test\r\n\r\n');
  await new Promise(r=>s.once('close',r));
  process.removeListener('uncaughtException',thrown);
}
server.closeAllConnections();
server.close();
JS
```

## Next

Owner net; trigger: the next goal (Node's http objects as streams) or a consumer hitting a missing
`'close'`. RED first: the 8b rows.
