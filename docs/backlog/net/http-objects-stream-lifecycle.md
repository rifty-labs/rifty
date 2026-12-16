---
area: net
status: draft
title: rifty's http objects miss Node's stream lifecycle — ServerResponse has no 'close' on a client abort and no destroy()
created: 2026-11-29
why: ServerResponse, the request sockets and the upgrade sockets are hand-written EventEmitters (ClientRequest too, by its class chain); code that waits for their 'close' (on-finished, Express, proxies) never hears back, a server res.destroy() throws TypeError, and Node's stream functions on them hang or throw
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

The socket matrix checks both cores. `ClientRequest` advertises writes
and rejects piping out with `ERR_STREAM_CANNOT_PIPE`. Both HTTP sockets
and both upgrades are recognized. Raw HTTP socket writes and end throw
`NotImplementedError` (fetch owns the wire). Socket async iteration still
throws. Today's `finished` accepts a lone finish event and its predicates
miss the client request's writable side. The generated core fixes both.
Upgrade early completion belongs to `net/ws-bridge-close`.

## Next

Owner net; trigger: the next goal (Node's http objects as streams) or a consumer hitting a missing
`'close'`. RED first: the 8b rows.
