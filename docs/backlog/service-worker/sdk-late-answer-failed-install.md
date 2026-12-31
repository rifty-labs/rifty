---
area: service-worker
status: draft
title: "SDK: a late service worker answer whose install then fails leaves the sandbox with that worker's parts until restart()"
created: 2026-12-31
why: beside an earlier active service worker that routes previews, a script without preview routing that answers its registration after 30 s and then fails to install makes `startBin` refuse and `toolchain.dev-hmr` report `throwing`, though the earlier worker serves the page and its preview would load
user_story: As an embedder whose new service worker failed to install, I want the sandbox to go on with the one that still serves the page, but today `startBin` refuses until I call `restart()`
sources: ["https://github.com/rifty-labs/rifty/pull/2191"]
code: [packages/rifty/src/sandbox-service-worker.ts]
---

## Context

Playwright's Chromium, no-COI SDK, 2026-12-31; a server holds the script past the 30 s (the page's clock), its
`install` rejects after 1.5 s; `/sw.js` is active before and after:

| | `toolchain.dev-hmr` | `startBin` |
|---|---|---|
| `main` 7b613412fa | `working` | the preview loads |
| #2191 e7042162f7 | `throwing` | `NotImplementedError … add the 'net' capability` |
| #2191 after `restart()` | `working` | the preview loads |

All of it is needed at once: `register()` answered later than its 30 s; an earlier active worker of another
composition in the scope; a rejected `install` of the new one after it answered the parts handshake. Rifty's own
service workers only call `skipWaiting()` there.

`partsOf` asks the worker the answer brought (`installing ?? waiting ?? active`) while it still installs: a message
to the outgoing one makes Chromium hold the takeover up to 30 s (#2191). Its answer stays when it turns `redundant`.
Before #2191 no parts were read after a late answer, so the preview worked here, and a worker without preview
routing that did install was reported `working`.

The sandbox's `logger` is warned once, at the late answer, that it has no preview and that `restart()` reads the
service worker again; `ports` does not come for a server a command started. The same holds for the takeover below.

The other way round (the earlier worker without preview routing, the failed one with it) the sandbox says `working`
beside a preview that does not load; so it did before #2191.

The parts also stay when another sandbox's script takes the scope over later: of two late answers, first the script
without preview routing, then `/sw.js`, the first sandbox refuses until `restart()` beside an active `/sw.js`. Before
#2191 its preview loaded. A sandbox opened in time refuses there too, on `main` as well: its child bridge keeps the
parts it read at the open. The step below does not change this one.

A `createSandbox` without `toolchain` gets the same warning, though it has no `restart()`; the one at the 30 s names it
there too, on `main` as well.

## Next

RED first: `besideRoutingFailed` in the real-clock row of `tests/no-coi/no-coi-service-worker-late.fault.spec.ts`
expects `working`, `started` and no late warning. Then `partsOf` asks the new worker as now, waits for the end of its
`install` and, when it is `redundant`, asks `registration.active`. In that order: the test's worker fails its `install`
only once asked, so a wait before the question never ends.
