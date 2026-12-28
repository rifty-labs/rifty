---
kind: epic
status: draft
title: A page in the preview runs its own service worker
created: 2026-12-28
value: A developer of a page with a service worker (a PWA, MSW with its worker) sees in the preview what it does on localhost, not a page of a browser that has none.
user_story: As a developer of a PWA, I want its service worker to answer the page in the preview, but today the preview has no `navigator.serviceWorker` and the page works without it.
---

## Outcome

Open, owner: user. Captured from a survey, no interview. Today a page in the preview has no service workers
(ADR-0690, compat `http.md`), which is honest and costs what the table says. Whether more is wanted, and which part,
is the user's.

| Without it, 2026-12-28 | |
|---|---|
| MSW 1, 2, 3 | mocks `fetch` and `XMLHttpRequest` in the page (its own fallback); not what the browser asks for itself: `<img>`, CSS, a form |
| `vite-plugin-pwa`, Workbox | the page works, no cache, nothing offline |
| code that does not look first | `TypeError` on `undefined` |

## What it would take

A second real one cannot be: a scope of an origin has one registration, a page one controller, both are rifty's
`sw.js`, and the browser asks for the script of `register()` past every service worker, at the host's server. So an
emulation, for any script and by no package's name:

- the script, read from the program's server, runs in a Worker of its own with what `ServiceWorkerGlobalScope` has:
  `install`, `activate`, `fetch`, `message`, `respondWith`, `waitUntil`, `clients`, `skipWaiting`, `caches`,
  `importScripts`;
- the page gets a container that speaks to it: `register`, `ready`, `controller`, `controllerchange`, `message`;
- the page's requests pass it before the program's server. To its own origin they are at the host already, so
  `sw.js` need not change; to another origin `sw.js` lets them by today, and has to hand them over.

Not by any size of it: a service worker that outlives the host's page (offline after the tab is closed), push,
background sync, notifications.

Price, an estimate: an emulated global with its differential tests against Chromium, larger than the preview's
cookies (ADR-0732). `sw.js` has little room: 8 888 of 9 300 bytes gzip at `8993d3cbaf`, bundled by esbuild, not the
packed file. MSW's part (`fetch`, `message`, `clients`) could be first, Workbox's (`install`, `caches`,
navigations) second.

## User scenario

Open, owner: user. Which is it for: a PWA that answers from its cache while the program's server is stopped, or
MSW with images and forms?

## Decisions

- 2026-12-28, the manager: until then the page has no `navigator.serviceWorker`.
- rejected route: an origin per port, which would let the browser do it all: ADR-0690 §Rejected.
