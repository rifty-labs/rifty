# ADR 0689: A net.Socket carries HTTP/1.1 and reads the bytes a program writes as requests

Status: Accepted
Date: 2026-12

> TL;DR: `net.connect`, `tls.connect` and `new net.Socket().connect(port)` open a real Duplex to a server of the project or, over the page's fetch, to a host outside. What the program writes is parsed as HTTP/1.1 requests; each goes the way of `node:http`'s and its answer comes back as bytes. Any other protocol refuses by name.

## Context

Clients that frame HTTP themselves (npm `undici`, discord.js over it) dial with `net.connect`/`tls.connect`
and refused at the first option. The mapped npm registry already had such a socket (`registry-socket.ts`),
the agents' own `net.connect` another one (`DirectSocket`), `net.Socket` was a third class, a deprecated
alias (ADR-0017). A browser opens no TCP: bytes a server does not read as HTTP cannot leave the page.

## Decision

1. **One class.** `net.Socket` (`http/socket.ts`) replaces the three. Whom it reaches is decided at
   `connect`: a loopback host is the project (ADR-0676), the mapped registry keeps its rules, any other
   host is outside.
2. **Bytes or an exchange.** A `ClientRequest` may take a loopback socket nothing was written to (an
   agent's `createConnection`, ADR-0600). Once bytes went in it is the program's own.
3. **The wire** (`http/wire.ts`), loaded with the first byte: no program that only uses `http` pays for it.
   One request at a time, both bodies streamed to the project's servers with backpressure, keep-alive,
   the server's FIN. Outside an upload is buffered whole: Chromium sends no stream over HTTP/1.1.
   One function decides what a connection does while no answer is on its way: the server's FIN, the end of a
   wait, or nothing. Every short order of events is compared with Node (parity `http/socket-order`).
4. **Refused by name**, and the socket closes: bytes that are no HTTP/1.1 request (`net.Socket.write`), a second
   request before the first is answered (`pipelining`: no client's default, and it took a write queue of its own), CONNECT,
   upgrade, HTTP/2, `Expect`, trailers, a body on GET, outside another `Host` (`net.Socket.write.<feature>`), certificates and other TLS choices
   (`tls.connect.<option>`): the browser verifies TLS and tells nobody how.
5. *(Inside the project superseded by ADR-0707: there bytes of any protocol pass. What follows holds outside.)*
   **A server that speaks first** (SMTP, MySQL) never will: a socket that only reads refuses after 5 s
   (`net.Socket.read`). Not where HTTP is known: an `http.Server` of the same process, the default port outside
   (80, 443). The cost: elsewhere an HTTP client silent that long before its first request is refused too (undici
   8 with a streamed body whose first part is late). Clients wait 10 s and more for a greeting; without the rule
   they report a timeout and the reason is lost.
6. **`connect` is honest for the project only**: nobody on the port is `ECONNREFUSED`. Outside, `'connect'` means
   that the page may ask; an unknown host or a CORS refusal comes with the request, and an idle connection never
   hears that its server closed it. A server of another process is asked for every 500 ms while a socket waits.
7. **The program's own dispatcher** in Node's global `fetch` runs undici's algorithm over it, whatever the URL.

Rejected: a dispatcher of rifty's in npm `undici`'s global slot (built, `t3/undici-dispatcher`): it served one
package, copied its pool's rules, and was wrong where they differ between majors.

## Consequences

- `undici` 6, 7, 8, their `MockAgent`, discord.js run unchanged; `ioredis`, `pg` to a host outside fail at once with the reason.
- Response names come in lower case and `1xx` heads are not seen: both already so in `node:http` here.
- Every method `tls.TLSSocket` adds (`getPeerCertificate()`, `getProtocol()`, …) throws by name; addresses are absent. `authorized`, `authorizationError` (2026-12-28):
  `true`, `null` once `fetch` answered, for it took the certificate (the mapped registry: its host did). `false`,
  `null` while `secureConnecting`, on `tls.connect`'s socket and a request's alike; `'secureConnect'` comes on a later
  turn and tells that the page may ask (npm's agent and others wait for it before they hand the socket over, so it
  cannot wait for the answer). Between the two, and in an error without an answer, both throw: Node says `true`, or
  `false` and the reason, and `fetch` tells neither. Not enumerable then: a copy of a socket throws at no moment.
- Raw TCP between two programs of the project: ADR-0707.

## Decisions

- 2026-12-27 — ADR-0709: a WebSocket handshake among the bytes opens the platform's WebSocket, and the socket becomes it; any other
  upgrade still refuses. While the program's own `connect` is on the prototype the socket has Node's `_handle`.

## Corrections

- 2026-12-27 (ADR-0704): §4, outside, a `Host` other than the address is no refusal: the request goes out, stderr says so.
