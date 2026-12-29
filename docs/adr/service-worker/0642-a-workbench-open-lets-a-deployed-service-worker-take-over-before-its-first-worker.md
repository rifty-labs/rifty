# ADR 0642: A Workbench open lets a deployed service worker take over before its first Worker

Status: Accepted
Date: 2026-12

> TL;DR: on a page beside an active service worker, an open asks for the deploy
> (`registration.update()`) and waits until it controls the page, at most 5 s,
> before it proves control and starts Workers.

> Correction 2026-12-29 (#1909): `register()` has an end too. Chromium queues it behind an unanswered check, and a script nobody
> answers never settles it: `createSandbox` and a Workbench open waited for ever, the Workbench with the page's lease. Now
> (`register-in-time.ts`) after 5 s the active service worker of the same script serves on, if it answers a ping of this protocol
> version (a Workbench then waits up to 5 s more for the deploy, as below); without one the wait ends after 30 s in a `ServiceWorkerRegistrationTimeoutError`. A Workbench open rejects with it, a
> sandbox opens without preview and children and says so. Chromium goes on with the request: an answer that comes later takes the
> page as any deploy does; an open sandbox works on under it, one that opened without gets its preview then and children with a `restart()`.
> The consequence below on "the page's next `register()`" no longer holds.

## Context

The first open after a deploy could hang and fail a minute later: the owner
Worker never came up. Chromium lost its script request. Measured (Chromium of
Playwright 1.60, one machine, a page that registers, gets PONG, starts a module
Worker):

- 0.12.0 → current: 5 hangs in 2118 replacements; current → current: 5 in 1389.
  So any deploy, not one version.
- In all 10 the request reached neither service worker nor server, `Worker`
  fired no `error`, a second `new Worker` and `fetch` on the same page worked,
  the new worker took control 8–63 ms later. A page reload helped 10/10.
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
- `update()` once per page and registration: an open that reaches the check while it runs waits
  for the same one, later opens only for a replacement already under way. Chromium looks for a deploy once after a page
  load, delayed while the page is busy; after that none of its own starts.
- No controller and no active service worker = first install: nothing to replace, no wait.
- No controller beside an active one (hard reload; unregister then register while another client
  lives): that one claimed its pages when it activated, so nobody gives this page a controller. It
  is asked to claim (`SW_CLAIM`), and the deploy is checked for and waited for as above: without the
  check a hard reload as the first load after a deploy failed, the earlier service worker not
  knowing `SW_CLAIM` (Chromium starts no check of its own there).
- The SDK (`createSandbox`) does the same, by the same function (`packages/service-worker/src/replacement.ts`),
  only on a page in the registration's scope that has no controller once `register()` has settled. On a hard
  reload its Worker starts after the wait, since the check may bring a deploy; a service worker that only
  `register()` brings back (unregistered while another client lives) is seen too late for that, and the Worker
  starts beside it. Every other SDK open is as before this ADR.
- `update()` rejects (offline, script gone): the open goes on.
- 5 s for the whole wait, then the open goes on as before this ADR, the hazard
  included. Chromium holds activation while the earlier service worker still
  serves requests, of this page or another; that must not refuse an open.
- Rejected: retry of a silent Worker (a slow start looks the same, and two
  owners must not run); `skipWaiting` only on the page's word (moves the update
  policy of every host, SDK and playground); reload on `controllerchange`
  (drops the user's page state).

## Consequences

- One extra request for the service worker script per load of a page beside an active one:
  4–20 ms on a quiet page on localhost, a round trip on a real host. The first
  open after a deploy also waits for the new version to install and claim:
  0.04–0.25 s on a quiet page, about 1 s while the page sends 4
  requests every 20 ms through the earlier one (0.05 s with 4 every 100 ms).
- The bound is met in ordinary life, not only behind another tab. Measured at a
  load average of 100–170: an open stream through the earlier service worker, 2 of
  2; 4 page requests every 100 ms, 3 of 94; every 20 ms for the first 0.4 s, 3 of
  21, and there the replacement had not come 4 s later either.
- A server that takes the check and never answers: this open goes on after 5 s,
  the page's next `register()` waits for the answer. Without this ADR that happens
  when the server is silent for Chromium's own check after load (measured: blocked
  for over 8 s); now also when it falls silent between that and the page's first
  open, and on a hard reload, where Chromium has no check of its own. Asked at every open it would hit any later one too: rejected.
- A page of this version does not work under a service worker of 0.13.0 or earlier (`SW_ROUTING_VERSION` 7, no
  `SW_CLAIM`), so a replacement held beside one ends in an honest refusal, not a hang; beside one of the same
  `SW_ROUTING_VERSION` that controls the page the open goes on under it. Workbench: 5 s here, then the
  control proof gets no valid PONG for `previewProbeTimeoutMs` (3 s by default, 30 s in the playground) and
  the open rejects (`Service-worker control proof timed out …`); a replacement that comes within the proof is
  still taken. SDK, hard reload: at most 5 s here, the Worker's start, 3 s for the child bridge (measured:
  8.2–8.8 s); then the sandbox opens, a child process throws `child_process.spawn.service-worker`, and
  `capabilityReport` says `toolchain.dev-hmr: degraded`. Once a service worker takes the page preview works;
  children come with the next `restart()` or `stopResident()`.
- A deploy that lands after the page's first open and before Chromium's delayed
  check (seconds after load) can still take over under a second open in that
  time (seen: Worker asked for at 1.3 s, control changed at 2.4 s; no loss seen).
  Accepted: asking at every open would trade it for the silent server above.
  Revisit on a reproduced hang there.
- Not covered: a deploy taken over by another tab while this one starts Workers,
  a replacement held longer than 5 s (above), and the no-COI SDK on a controlled page, which starts its
  Worker beside `registerServiceWorker`:
  `docs/backlog/service-worker/deploy-update-controller-handoff-navigation.md`.
- Proof: `tests/browser-unit/service-worker-replaced-at-open.fault.spec.ts`,
  `tests/no-coi/no-coi-hard-reload.spec.ts`, `service-worker/tests/replacement.test.ts`.
