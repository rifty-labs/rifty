---
area: net
status: draft
title: The client ClientRequest and IncomingMessage lack http members Node has; they read undefined
created: 2026-12-09
why: A guest reading `req.agent`, `req.maxHeadersCount`, `req.outputSize`, `req.socketPath`, `res.signal` or `res.client` gets `undefined` where Node gives a value; a guest setting `req.maxHeadersCount` or `req.sendDate` changes nothing
sources: [tools/node-parity-runner/cases/http/client-member-names.case.ts]
code: [packages/net/src/http/client-request.ts, packages/net/src/http/request.ts]
---

## Context

Parity `http/client-member-names` (Node v24.16.0, PR #726 final review) lists every public member
name of the client request and response; the http ones rifty lacks are declared there under this item:

- `ClientRequest`: `agent` (Node: the Agent, a fresh one for `agent: false`),
  `chunkedEncoding`, `insecureHTTPParser`, `joinDuplicateHeaders`, `maxHeaderSize`,
  `maxHeadersCount` (`null`; a number caps the response's header pairs), `maxRequestsOnConnectionReached`,
  `onSocket`, `outputSize`, `parser`, `sendDate`, `socketPath`, `strictContentLength`,
  `upgradeOrConnect`, `useChunkedEncodingByDefault`.
- client `IncomingMessage`: `client` (the socket), `joinDuplicateHeaders`, `signal` (an `AbortSignal`
  aborted on the message's destroy).

`uniqueHeaders` of `http.request` joins the values over a socket of the program's own (ADR-0705); over the platform's the server
sees `1, 2` where Node sends `1; 2`. `strictContentLength` set on a request: the same two ways.

Writable/Readable members are not here: `net/http-objects-stream-lifecycle` (request),
`runtime-js/stream-core-node-sources` (response). `req.clearTimeout` and `res.upgrade` were delivered in PR #726.

`http.ClientRequest` called on an object of the program's own (`ClientRequest.apply(this, args)` after `util.inherits`, `class extends`) throws
`http.ClientRequest.subclass` (ADR-0705). nock 13.5.6 does it for a `new http.ClientRequest` it lets through to a server.

`'prefinish'` of a request reaches its listeners over a socket of the program's own only; `req.constructor` is not
`http.ClientRequest` (its class is one, `http.ClientRequest` is made per `node:http`).

## Question

Which members carry behaviour the transport can honour (`signal`, `client`, `outputSize`,
`strictContentLength`), which are inert values in Node too for the fetch transport's requests, and which
must throw (`maxHeadersCount` set to a number)? Probe
each against Node with the library that reads it before deciding.
