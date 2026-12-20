---
area: service-worker
status: draft
title: A no-COI child filesystem request in flight while the rifty SW updates may be dropped and end as a 504
created: 2026-12-20
why: 'The page bridge accepts REQUEST messages only from the current peer (controller, or `registration.active` with `serviceWorkerScope`); a request the previous worker took before an update swapped the peer would be ignored and its child call end as "outcome unknown" after 30 s'
sources: ['PR #973 review round 1 (Codex finding 2, 2026-12-20)', docs/adr/runtime-js/0539-serve-no-coi-child-filesystem-calls-through-service-worker.md, docs/backlog/service-worker/deploy-update-controller-handoff-navigation.md]
code: [packages/service-worker/src/sync-fs-bridge.ts, packages/service-worker/src/sw.ts]
---

## Context

`connectSyncFsBridge`'s listener drops a message whose `event.source` is not
the live peer. Sequence: the old SW intercepts a child's sync XHR, an update
(`skipWaiting` + `claim`) makes another worker the peer, the old SW's REQUEST
reaches the page → dropped; its fetch answers 504 after `TIMEOUT_MS` (30 s).
Shown only with fakes for the browser APIs (round-1 reviewer); not reproduced
in a browser. Same on main's default path (controller), before #914.
Dedup: no item, trap or declined concept on SW updates of this route. Related:
`deploy-update-controller-handoff-navigation` asks whether an update should wait
for clients instead of `skipWaiting` + `clients.claim` (`sw.ts`); without the
mid-session swap this sequence is unreachable.

## Question

Does a real engine deliver the old worker's REQUEST after the swap (or
terminate the old worker first, making the XHR a network error)? If it
delivers, is the answer in the update policy (`deploy-update-controller-handoff-navigation`)
or in the bridge's source rule? Not decided.
