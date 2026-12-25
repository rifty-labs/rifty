---
area: net
status: draft
title: Between two processes an early reply waits for the upload and a dropped connection is a 502
created: 2026-12-23
why: "a client in another guest process hears a 413 sent during its upload only after the whole body is out, never if it stalls; a connection the server drops without an answer reaches it as `502` with a body, Node's gets `ECONNRESET`"
user_story: As a developer running a server and its client as two processes, I want the client to fail as in Node, but today it reads a 502 my server never sent
sources: ["PR #1027, 2026-12-23: parity http/server-close-matrix against Node v24.16.0, cells `…/two`"]
code: [packages/net/src/cross-realm/preview-port.ts, packages/net/src/http/client.ts]
---

## Context

`dispatchCrossRealmLoopback` posts one `request` frame with the whole body, so the server's `'request'`
waits for the client's `end()`. An `error` frame before the answer settles as a plain 502 response.
In one process both are as in Node. Same on main before PR #1027.

A server killed after it accepted the request, before its answer: the client waits 30 s and reads a 502,
Node's gets `ECONNRESET` at once. The table of ports (ADR-0671) knows of the death.

A server that closes and listens again in one turn, computing in between, over and over: a waiting request
reaches it once, but late (17.6 s seen, PR #1526). Node's gets `ECONNRESET` at the first close.

A WebSocket client of a busy server that is killed before it took the connection gets `ECONNREFUSED`,
Node's `ECONNRESET` (`http/client-upgrade.ts`: the lock was held at the dial, then is free).

Declared in `tools/node-parity-runner/cases/http/server-close-matrix.declared.ts`; compat
`http.md`, row Cross-realm `http.request` loopback.
