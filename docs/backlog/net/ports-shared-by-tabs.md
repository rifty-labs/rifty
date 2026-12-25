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
its processes find each other's ports in a table of their own (ADR-0671).

The per-port `BroadcastChannel`, the bind-claim on it (ADR-0186) and the port's Web Lock (ADR-0180) are
named by the port alone, and all three span the origin. Only preview frames carry a run scope
(ADR-0409); a guest's own request has none.

Two no-COI Chromium tabs, a server on 3000 in the first, a client in the second, 2026-12-23: the first
tab's server answers, on main and on PR #1027. If its thread is busy, main refuses after 500 ms and PR
#1027 waits for its answer. By the code, not run: `listen(3000)` in the second tab gets `EADDRINUSE`
from the first.

## Next

RED first: two tabs, the same port in both. One namespace of ports per running project, in the names of
all three at once. To settle: what names it in the SDK (the preview's run scope is a candidate), and that
two processes of one project still share it.
