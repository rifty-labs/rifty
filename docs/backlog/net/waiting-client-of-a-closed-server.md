---
area: net
status: draft
title: "A client of another process that waits for a busy server hears its close late, a WebSocket one as a refusal"
created: 2026-12-23
why: "a client whose server closed or died before it took the connection gets `ECONNRESET` in Node; here it can be answered late, and a WebSocket client is told `ECONNREFUSED`"
sources: ["PR #1526"]
code: [packages/net/src/cross-realm/loopback.ts, packages/net/src/http/client-upgrade.ts]
---

## Context

A server that closes and listens again in one turn, computing in between, over and over: a waiting request
reaches it once, but late (17.6 s seen, PR #1526). Node's gets `ECONNRESET` at the first close.

A WebSocket client of a busy server that is killed before it took the connection gets `ECONNREFUSED`,
Node's `ECONNRESET` (`http/client-upgrade.ts`: the lock was held at the dial, then is free).
