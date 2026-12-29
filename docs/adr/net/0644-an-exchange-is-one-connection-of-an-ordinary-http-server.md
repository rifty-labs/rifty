# ADR 0644: An exchange is one connection of an ordinary http.Server

Status: Accepted
Date: 2026-12

> TL;DR: `http.Server` is Node's emitter over `net.Server`; each registry exchange is one connection with its own socket, and an option is honoured, accepted without effect, or refused by name.

## Context

Fastify, NestJS, Apollo Server and socket.io read the server object before serving: timeouts, `ref`/`unref`,
`listeners('request')`, `req.connection`, `instanceof https.Server`. rifty kept the handler private and threw on
any option. The port registry has requests, not TCP connections.

## Decision

1. `net.Server`, `http.Server`, `https.Server` are constructor functions as in Node (`http.Server(app)`,
   `Server.call(this)`, `class extends`). The handler is a `'request'` listener; `emit('request')` is the only dispatch.
2. An exchange is one connection: `ServerSocket` opens with the request and closes once the reply is out and the
   upload here. Node's per-connection parts act on it: `'connection'`, `setTimeout`, `requestTimeout`, `maxConnections`,
   `closeAllConnections`, `req.socket.destroy()`, `close()` waiting. No keep-alive: a connection is never idle.
   The socket alone ends it, and only it knows whether it lives: `req.destroy()`, `res.destroy()` before the response
   closed, and a client that leaves destroy it; response and request follow from its close. The upload's pump tells it
   the end of the upload, read by the program or not. It holds `close()` and the process until the program gave the
   whole answer: `end()`, or all its `Content-Length` says, where the client's body ends too. Neither the rest of an upload nor the reader holds them:
   Node has a kernel that takes the bytes and a client that closes, the registry neither, and each of them was a hang.
   A reader that takes nothing for 2 s while the program waits for `'drain'` stops holding them too. So `close()` can
   finish before Node's; the answer still goes out. Acceptance: it finishes wherever Node's does and a client gets all
   Node's gets (`http/server-close-matrix`). Its error is
   `'clientError'`. Raw bytes written before a response starts are the reply (that handler's documented use); after
   it, a raw write throws, except in a `'clientError'` handler, where it breaks the reply and the connection closes.
   `net.Server` and upgraded sockets go through the same `openConnection` and `emitConnection`. A raw reply is whole when
   its socket ends, nothing else tells, so `close()` of a `net.Server` waits for none (as before this ADR).
3. Options are validated as Node's. Delivered: message classes, `requestTimeout`, `highWaterMark`, `uniqueHeaders`,
   `rejectNonStandardBodyWrites`. Kept and readable, no effect, because the transport owns the matter: keep-alive,
   head parsing and TCP settings. Refused: `optimizeEmptyRequests`, `shouldUpgradeCallback`, `pauseOnConnect`,
   `blockList`. Unknown keys are ignored. The table is `docs/public/compat/http.md`.
4. `listen` takes every Node form (promotes Q-2026-05-30-101, `listen({ port, host })`); a path is a
   Unix socket's (ADR-0705, Corrections); `fd` or `handle` throws by name.
5. A server holds the process while referenced; an open connection (2), or a reply on its way to
   another realm, holds it past `close()` too (`holdLoop`, `portsHoldLoop`). In no-COI a server left listening at the program's end
   closes with it (`openProgramNet`); an open request retires the realm.
6. A client in another realm leaves as a TCP peer does, and its connection ends. While its realm lives it says so
   (`cancel`, a WebSocket `close`), until the connection closed, not the answer: a head can go out alone. A killed process or a closed page cannot: each realm holds one Web Lock for life
   and the server waits for it (`realm-life.ts`). An idle timer would cut a quiet stream; a lock per exchange would
   tell both, at a lock for every request. A bridge that refuses a reply cancels it.
7. A `node:http` request to a port this realm is still claiming (ADR-0731) waits for the claim, a second `listen` on
   it is refused and `close()` frees it: in Node `listen()` has bound.
8. `https.Server` exists for `instanceof` and `extends`; constructing it is the TLS ceiling (ADR-0010).

## Consequences

- A connection-scoped feature needs no second mechanism: it acts on `ServerSocket`.
- `emit('connection', socket)` with a program's own stream: its bytes are read by Node's connection listener (ADR-0705,
  Corrections). The connection a `net.Server` has of one exchange throws `http.Server.connection`: it is no stream.
- `ServerResponse` is still a class outside Node's stream chain (`net/http-objects-stream-lifecycle`), so
  `fastify.inject()` (`http.ServerResponse.call(this)`) does not run.
