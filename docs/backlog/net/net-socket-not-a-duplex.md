---
area: net
status: draft
title: Constructing net.Socket prints a deprecated-alias warning
created: 2026-11-30
why: Programs reading stderr get an extra line absent in Node
sources: [docs/backlog/runtime-js/reference/stream-core-consumer-guard-rows/README.md]
code: [packages/net/src/net.ts]
---

## Context

`g-class-chain.cjs` and `g-net-server.cjs` against Node v24.16.0:
`Socket` and `HttpFramedSocket` are now Duplex streams. Both match
all 26 operations. Workbench and SDK still print
`[rifty/net] net.Socket is a deprecated alias …` once (ADR-0017).
Node prints nothing.

## Next

Owner net. Trigger: a guest depending on clean stderr. Check the
deprecation contract and the two consumer rows.
