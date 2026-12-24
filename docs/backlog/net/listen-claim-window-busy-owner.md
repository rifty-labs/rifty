---
area: net
status: draft
title: "`listen` on a port whose owner's thread is busy binds it twice"
created: 2026-12-23
why: two servers on one port, and a client reaches either; Node refuses the second with `EADDRINUSE`
user_story: As a developer who starts a second dev server while the first one compiles, I want `EADDRINUSE` as in Node, but today both listen
sources: ["PR #1027 merge queue, 2026-12-23: the same clock in the client's port probe"]
code: [packages/net/src/cross-realm/port-claim.ts, packages/net/src/cross-realm/realm-life.ts]
---

## Context

A claimant waits 100 ms for the owner's `claim-deny` (ADR-0186 D2). An owner that runs synchronous code
for longer does not answer, and the claim is won. Two Workers, the first blocks its thread for 1.5 s in
its `listen` callback, the second then listens on that port, 2026-12-23:

| host | the second `listen` |
|---|---|
| Node 24.16.0 | `listen EADDRINUSE: address already in use` |
| rifty (main and PR #1027) | `'listening'` |

The same 100 ms refuse a client of another process: a server that calls `listen(port)` and at once tells
the port to another process, whose `http.get` then gets `ECONNREFUSED`; Node answers `ok`. Told from the
`listen` callback, the request is answered. Two Workers, 2026-12-24, main and PR #1027.

## Next

RED first: a row beside parity `http/server-busy`. Since PR #1027 a realm that serves a port holds the
Web Lock `rifty:port:<n>`: a claimant can ask it (`watchPort`) instead of the clock. To settle: a port held
by a dev-server preview, which today denies nobody (ADR-0186 D5), would then refuse a `listen` too.
