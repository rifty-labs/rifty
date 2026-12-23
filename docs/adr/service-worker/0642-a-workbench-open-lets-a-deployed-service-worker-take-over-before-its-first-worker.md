# ADR 0642: A Workbench open lets a deployed service worker take over before its first Worker

Status: Accepted
Date: 2026-12

> TL;DR: on a page that already has a controller, an open asks for the deploy
> (`registration.update()`) and waits until it controls the page, at most 5 s,
> before it proves control and starts Workers.

## Context

The first open after a deploy could hang and fail a minute later: the owner
Worker never came up. Chromium lost its script request. Measured (Chromium of
Playwright 1.60, one machine, a page that registers, gets PONG, starts a module
Worker):

- 0.12.0 → current: 5 hangs in 2118 replacements; current → current: 5 in 1389.
  So any deploy, not one version.
- In all 10 the request reached neither service worker nor server, `Worker`
  fired no `error`, a second `new Worker` and `fetch` on the same page worked,
  the new worker took control 9–63 ms later. A page reload helped 10/10.
- Of a stream of module Workers, classic Workers, fetches and images across
  replacements only a module Worker was lost (1 in 1756 requests).

`sw.ts` runs `skipWaiting` + `clients.claim`, so the replacement lands under a
running open. PONG does not exclude it: the earlier service worker answers.
With a changed URL `register()` starts it at once. With the same URL Chromium
checks after load, once the page is quiet: 1.6 s after load at rest, 6.7 s
with a request every 400 ms. That is inside or after an open.

## Decision

- `awaitServiceWorkerReplacement` runs between `register()` and the control
  proof: `update()`, then wait until the newest service worker controls the page
  or is `redundant`. `activated` ends the wait too, for a page another
  registration controls; alone it would cost 1 s, Chromium reports it that long
  after the claim.
- No controller = first install: nothing to replace, no wait.
- `update()` rejects (offline, script gone): the open goes on.
- 5 s for the whole wait, then the open goes on as before this ADR. Chromium
  may hold activation while the earlier service worker still serves a request,
  for example another tab's preview stream (not measured); that must not refuse
  an open.
- Rejected: retry of a silent Worker (a slow start looks the same, and two
  owners must not run); `skipWaiting` only on the page's word (moves the update
  policy of every host, SDK and playground); reload on `controllerchange`
  (drops the user's page state).

## Consequences

- One request for the service worker script per open on a controlled page:
  4–20 ms on localhost, a round trip on a real host. The first open after a
  deploy also waits for the new version to install and claim (12–48 ms there).
- Not covered: a deploy taken over by another tab while this one starts Workers,
  a replacement held longer than 5 s, and the no-COI SDK, which starts its Worker
  beside `registerServiceWorker`:
  `docs/backlog/service-worker/deploy-update-controller-handoff-navigation.md`.
- Proof: `tests/browser-unit/service-worker-replaced-at-open.fault.spec.ts`,
  `service-worker-control.test.ts`.
