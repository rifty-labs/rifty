---
area: net
status: draft
title: "no-COI: tabs of one origin share guest ports: a request can reach another tab's server"
created: 2026-12-23
why: two tabs, or two embedded riftys on one origin, each with a server on 3000, are two computers to their users; today one's client can get the other's answer
user_story: As a developer with two projects open in two tabs, I want each project's `localhost:3000` to be its own, but today a request that misses in its own process is answered by the other tab
sources: ["PR #1027 review, 2026-12-23: two no-COI Chromium tabs"]
code: [packages/net/src/cross-realm/preview-port.ts, packages/net/src/cross-realm/port-claim.ts, packages/net/src/cross-realm/realm-life.ts]
---

## Context

no-COI only: a second COI Workbench on one origin does not open (`WorkbenchOriginOccupiedError`, ADR-0293), and
its processes find each other's ports in a table of their own (ADR-0671), over port channels named by it
(ADR-0688 Corrections, C01): an SDK sandbox's Worker beside it hears none of its HTTP requests. A preview's
`WebSocket` it does hear, and Workbench's server the SDK's: that channel is named by the port alone.

The per-port `BroadcastChannel`, and the port's Web Lock, which `listen` takes (ADR-0731), are
named by the port alone, and both span the origin. No request says which project it is of, the
preview's neither since ADR-0688.

Two no-COI Chromium tabs, a server on 3000 in the first, a client in the second, 2026-12-23: the first
tab's server answers, on main and on PR #1027. If its thread is busy, main refuses after 500 ms and PR
#1027 waits for its answer. `listen(3000)` in the second tab gets `EADDRINUSE`
from the first (`tests/no-coi/no-coi-port-owner.spec.ts`).

The preview's cookies (ADR-0732) follow: both hosts pass a page's WebSocket on, the server takes the first,
and its `Cookie` may be the other tab's.

## Next

RED first: two tabs, the same port in both. One namespace of ports per running project, in the names of
both at once. To settle: what names it in the SDK, and that
two processes of one project still share it.
