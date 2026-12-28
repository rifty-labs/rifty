---
area: service-worker
status: draft
title: "Without isolation, going back to a page ends its child process that was reading a file"
created: 2026-12-28
why: a page the browser keeps for Back comes back alive, but a child whose file call fell between leaving and returning ends with a 503
user_story: As a developer on a page without cross-origin isolation, I want a dev server or test run to go on after I follow a link and press Back, but today a busy child process ends with a file error
sources: [docs/adr/runtime-js/0539-serve-no-coi-child-filesystem-calls-through-service-worker.md, docs/backlog/service-worker/sync-fs-request-across-sw-update.md]
code: [packages/service-worker/src/sync-fs-bridge.ts, packages/runtime-js/src/ipc/no-coi-child-transport.ts]
---

## Context

`main` 807111db0c0, Chromium 148 (`--headless=new`, back/forward cache on), the no-COI harness page. A program
starts a child that calls `fs.readFileSync` without pause; the page goes to another address and returns by Back.
The page is restored from the back/forward cache (`pageshow` with `persisted: true`), the child is not alive:
3 of 3 runs, seconds after a healthy start,

```
Error: child filesystem transport failed (503); mutation outcome unknown
```

`sync-fs-bridge.ts` asks
`clients.get(<owner id>)` for every call; its one 503 is `child filesystem owner is unavailable`, given when no window
comes back, and the child takes only the bridge's own answers. In the run the page's own WebSocket (Vite's client)
was stubbed, as an open one can keep a page out of the cache.

No item, trap or declined concept names the back/forward cache (`bfcache`, `pagehide`, `persisted`). The nearest,
`sync-fs-request-across-sw-update`, is a call lost when the Service Worker itself changes.

## Question

What should a file call get while its page is in the cache? The owner is frozen, not gone, and the Service Worker
cannot tell the two apart by `clients.get`. A repeat of the call is not allowed when its outcome is unknown
(ADR-0539); behind this 503 the request was never given to the owner. By the code, a call given to the page just before it
freezes is another case, not tried: it may wait out the bridge's 30 s and end with 504, its outcome unknown.
