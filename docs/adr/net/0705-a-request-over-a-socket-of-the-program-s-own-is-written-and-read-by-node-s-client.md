# ADR 0705: A request over a socket of the program's own is written and read by Node's client

Status: Accepted
Date: 2026-12

> TL;DR: when an agent or `createConnection` gives `http.request` a socket the platform did not open for that request, the request goes into it as bytes and the answer is parsed from it, by Node's own `_http_client.js`, `_http_common.js` and llhttp. They are one file, `http-parser.wasm`, read by the first such request or the first `require('_http_common')`. Every other request keeps its way.

## Context

A program answers its own requests, or carries them over a link of its own, by giving `http.request` a `Duplex`
(`createConnection`, an agent's, `req.onSocket`). rifty refused it (`http.ClientRequest.onSocket`): its request is an
exchange of the port registry or the page's `fetch`, with no bytes. HTTP mocks also `require('_http_common')` for
Node's `HTTPParser`, extend `http.ClientRequest` and call `url.urlToHttpOptions`; the three names were absent.

## Decision

1. **When.** The request got a socket the platform did not open for it. The exchange the base `createConnection` minted
   for this request, and an unused `net.connect` to the project's server the request names, stay exchanges (ADR-0600).
2. **Node's code, not a likeness.** llhttp 9.4.1 as wasm, `_http_common.js` whole, of `_http_client.js` the socket half
   by statement (`tools/publishing/generate-node-http-parser.mjs`, pinned, `pnpm check:node-http-parser-drift`). Written
   here: `binding.ts`, what `node_http_parser.cc` is in Node, held to it by parity `http/http-parser`.
3. **One request object.** rifty's `ClientRequest` stays what the program holds; Node's `OutgoingMessage` renders and
   writes for it. What the program called before the socket came is called again on that message, as Node queues it;
   what only bytes can do (`setNoDelay(false)`, `addTrailers`) refuses once the platform's exchange is known.
4. **A file, not the bundle** (ADR-0640): 77 KB, 25 KB gzipped. A program without such a socket reads nothing.
5. **`http.ClientRequest`** makes requests with `new`. Its prototype is Node's place in the class chain, not where rifty's
   requests find their methods: `util.inherits` and `instanceof` work, a patch of the prototype reaches no request,
   `class extends http.ClientRequest` refuses by name.

Rejected: Node's `_http_client.js` and `_http_agent.js` for every request (the exchange carries what bytes cannot:
streamed uploads to `fetch`, the browser's decoded answers); a parser written here; bytes into a stream wrapped
around the exchange the base `createConnection` minted (it has none: refused on the request).

## Consequences

- Over such a socket `Expect`, CONNECT, an upgrade, a body on GET and trailers are Node's. Over a `net.connect` of the program's own the
  bytes meet ADR-0689, which refuses some of these by name.
- The isolate guest has no `_http_common`. Bare `@riftydev/net` has no file: `http.HTTPParser` refuses.

## Corrections

- 2026-12-29: the server's half is in the same file. `_http_server.js`'s `connectionListener` and all it calls, by statement;
  `ConnectionsList` in `binding.ts`, after `node_http_parser.cc`. It reads the connections of an `http.Server` that are bytes:
  `emit('connection', stream)`, `http._connectionListener`, a server on a path. Its limits, errors, pipelining, `Expect`,
  CONNECT, upgrades and timeouts are Node's (parity `http/server-own-connection`, `http/server-on-a-path`). A request to a
  port stays an exchange (ADR-0644): nothing is parsed there, and its server reads no file. `http.request({ socketPath })`
  and `net.connect('/path')` for a request are bytes too. 99 KB, 31 KB gzipped.
  Rejected: every connection of an `http.Server` as bytes. The exchange carries the browser's decoded answers and streams to
  the preview, and each request would cross the parser twice.
