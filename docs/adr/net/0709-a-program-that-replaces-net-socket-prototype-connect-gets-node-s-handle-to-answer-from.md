# ADR 0709: A program that replaces net.Socket.prototype.connect gets Node's handle to answer from

Status: Accepted
Date: 2026-12

> TL;DR: while a program's own function stands on `net.Socket.prototype.connect`, every connection of `node:http`, `fetch`, `net` and `tls` goes through it, over a socket with Node's `_handle`. Whoever takes that handle answers with bytes (ADR-0705); a `connect` that only calls the platform's changes nothing.

## Context

Request mocks moved from replacing `http.request` to replacing the connection: `@mswjs/interceptors` (msw 3, nock 15) patches
`net.Socket.prototype.connect`, takes `connect`/`connect6` of the socket's `_handle`, reads the request from `_writeGeneric` and
pushes the answer. In rifty a request opens no connection: the mock was never asked and the request went out. Tracers patch
the same method and call the original.

## Decision

1. **Only while it is replaced.** Every way is as before when the platform's `connect` is on the prototype, again after `restore()`.
2. **The moment is Node's.** `_handle.connect(req, address, port)` is called on the tick after `connect`, or after the program's
   `lookup`, behind `'connectionAttempt'`. A handle nobody took is the platform's: `net.Socket` as ADR-0689 has it.
3. **A request hears of its socket a tick after that, as in Node, and takes it then.** `node:http` and `fetch` open such a socket
   first. By the request's tick the handle's `connect` was called: replaced by then, the request goes in as bytes; the platform's,
   the request takes this very socket for its exchange, so a tracer sees the events of the connection the request has. An own
   `lookup` answers after `'socket'`: bytes. The two ticks are in Node's order, nothing waits for a signal. `fetch` waits for the
   connection, closes it and goes by its own exchange; one the program closed fails it as in Node. It asks at each hop, replaced
   before the first or not.
4. **What is let through** is sent by a second socket of the platform (ADR-0689), and only there refused by name.
5. **A WebSocket handshake is bytes too**: `wire.ts` opens the platform's WebSocket and the socket becomes it. So `ws` over a
   `net.connect` of the program's own, and undici's `WebSocket`, work without any mock. What is written behind the handshake before the
   101, or after a refusal, is refused (`net.Socket.write.upgrade`): RFC 6455 has a client wait. Rejected: to keep it until the
   answer (each way to end needs its own rule, and four had a bug).
6. **In the file, not the bundle**: the handle, `lookup` and `fetch`'s side are in `http-parser.wasm` (ADR-0705).

Rejected: deciding as soon as the program's `connect` returned, over a second socket (one that takes the handle later was
passed by, a tracer saw a connection that only closed); patching `http.request` for the mock (it is not what these versions call,
and `fetch` has none); every request over such a socket always as bytes (they refuse what an exchange carries); a real `TCP`
handle class (nothing else asks for one).

## Consequences

- With a mock loaded, a request it lets through meets ADR-0689's refusals (`net.Socket.write.<feature>`): `Expect`, a body on GET,
  CONNECT and a dotted path do not reach a server of the project, as they do not without a mock (`net/own-connection-to-own-server`).
- `fetch` to a port it blocks (`:9`) calls the program's `connect`, then fails with `bad port`; Node fails before.
- `fetch` whose socket the program closed without an error, before the request, fails with `other side closed`; undici never ends.
- `fetch`'s socket closes without undici's `UND_ERR_INFO`: undici closes a connection it used, this one carried nothing.
- A handle that connected without anyone taking the bytes refuses the write: `net.Socket._handle.writeBuffer`.
- No connection is pooled for an exchange, so the program's `connect` is called for each request, where Node keeps one alive.
- `tls.connect()` gives `instanceof tls.TLSSocket`; its `_wrapHandle` and `_start` refuse: no TLS runs here. A socket the program
  took has Node's members and its `checkServerIdentity`, over what the handle answers; without one the check is refused:
  `tls.TLSSocket.checkServerIdentity`. Once the platform dials, they refuse: the browser tells nothing of its TLS.
