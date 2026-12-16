---
area: net
status: draft
title: rifty's http objects miss Node's stream lifecycle — ServerResponse has no 'close' on a client abort and no destroy()
created: 2026-11-29
why: ServerResponse and ClientRequest are hand-written EventEmitters; code that waits for their 'close' (on-finished, Express, proxies) never hears back, a server res.destroy() throws TypeError, and Node's stream functions on them hang or throw
sources: [docs/backlog/runtime-js/reference/stream-core-consumer-guard-rows/README.md, docs/backlog/epics/node-streams-as-in-node/map.md]
code: [packages/net/src/http/response.ts, packages/net/src/http/server.ts, packages/net/src/http/request.ts, packages/net/src/http/upgrade-socket.ts]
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
| `req.socket` (`PortRegistrySocket`), client `req.socket`/`res.socket` (`ClientSocket`, an `EventEmitter`) | `finish`/`close`, `finished` → `ERR_STREAM_PREMATURE_CLOSE` | server: no events, `finished` never calls back; client: `'close'`/`'free'` as Node (client teardown matrix, PR #726), `finished` calls back with `null` (Node `ERR_STREAM_PREMATURE_CLOSE`) |
| `addAbortSignal` + abort on `res` | `destroyed=true`, `close`, client `ECONNRESET` | uncaught `TypeError: stream.destroy is not a function`; client `200` |
| `addAbortSignal` + abort on `req.socket` | `destroyed=true`, `ABORT_ERR`, `close` | uncaught `NotImplementedError` `http.IncomingMessage.socket.destroy` |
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
- `http.createServer() res.socket` is `undefined` (`ServerResponse` has no `.socket` property; Node: `net.Socket` === `req.socket`).
- `ServerResponse.write(chunk)` (`response.ts:259`) ignores its callback argument: `Duplex.from({ readable, writable: res }).write('D', cb)` hangs (`does not settle`) on `main` today (Node: `cb null`).
- `ServerResponse` lacks `writable: true` for `pairWritable`.

The socket matrix checks the installed Node core. `ClientRequest` matches all
26 operations. The HTTP and upgrade sockets extend Duplex. Raw HTTP
socket writes and end still throw `NotImplementedError` (fetch owns the
wire). The server request socket still cannot tear down its transport.
See `net/ws-bridge-close` for upgrade teardown.

The `socket-edges.cjs` table (Node v24.16.0) covers three additional gaps:
- GET/POST socket `end()` from `finish` or `res.close` still throws `http.socket.end`.
- A framed server destroying before a response causes socket `error ECONNRESET`,
  `close` instead of socket `end`, `close` (Node reports the error on the request).
- A client destroying its request does not notify the framed server. After
  draining the request with a `data` or `readable` listener, Node emits `end`
  and rifty waits indefinitely. Same on 650a7269c.

The timing rows in `socket-edges.cjs` call end or destroy synchronously,
from a tick, microtask, immediate or timer. Two differing live Node traces
are counted and excluded. `socket-edges.ts` records the remaining differences:
the bridge can end before a following immediate, and framed or upgrade
close can precede a timer or immediate that on Node ran first. The client
can start shutdown after an immediate queued by its own `end` listener.
A zero-delay timer queued after `end(frame, cb)` in an immediate can
beat shutdown on both hosts when the submitting turn runs long.

## Next

Owner net; trigger: the next goal (Node's http objects as streams) or a consumer hitting a missing
`'close'`. RED first: the 8b rows.
