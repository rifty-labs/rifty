---
area: net
status: draft
title: "A server killed during a request answers its client 502 after 30 s"
created: 2026-12-24
why: "Node's client gets `ECONNRESET` (socket hang up) at once; ours waits 30 s and then sees an HTTP reply nobody sent, so a retry on error never runs"
sources: [docs/adr/net/0180-cross-realm-http-request-loopback-via-the-preview-broker.md]
code: [packages/net/src/cross-realm/preview-port.ts]
---

## Context

Review of PR #1475 (2026-12-24, no-COI SDK, Chromium). A program spawns a server that takes a request and
does not answer, then `child.kill()`. Node 24.16.0: `ECONNRESET`, then `close null SIGTERM`. rifty:
`close null SIGTERM`, then after 30 s status 502, body `cross-realm loopback accepted but no reply`.

`dispatchCrossRealmLoopback` learns of the owner only from its frames; a terminated Worker sends none, so the
30 s no-progress timer ends the wait. The same code serves COI children.

## Question

Who tells the waiting clients that the owner is gone: the parent, which sees the child's end, or a lock the
owner holds while it lives?
