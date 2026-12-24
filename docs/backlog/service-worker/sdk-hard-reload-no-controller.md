---
area: service-worker
status: draft
title: A sandbox opened after a hard reload has its preview and child processes
created: 2026-12-23
why: "Chromium gives a hard-reloaded page no controller beside an active service worker. Workbench asks that worker to claim the page (`SW_CLAIM`); `createSandbox` does not."
user_story: "As an embedder's user, I want the page to work after Shift+Reload, but the sandbox then opens without preview and child processes."
sources: [https://github.com/rifty-labs/rifty/pull/1207]
code: [packages/service-worker/src/register.ts, packages/service-worker/src/sync-fs-bridge.ts, packages/service-worker/src/preview-bridge.ts, packages/rifty/src/sandbox-service-worker.ts]
---

## Context

Chromium, no-COI SDK, 2026-12-23: `/sw.js` active, reload, `createSandbox`, `fork` of a child, a resident HTTP
server in the preview iframe. 3 of 3 runs each:

| | Ordinary reload | Hard reload (`Page.reload`, `ignoreCache`) |
|---|---|---|
| page controlled | yes | no, to the end |
| `createSandbox` | 0.1 s | 3.1 s |
| child | runs, exit 0 | `NotImplementedError child_process.spawn.service-worker` |
| preview | the server's answer | `No client to serve preview port 4174` |
| `capabilityReport`, `toolchain.dev-hmr` | `working` | `working`, falsely |

Only sign for the host: the warning `no-COI children unavailable: Error: no controlling rifty Service Worker`.

By the code: `registerServiceWorker` returns at once when `registration.active` exists, so `bootServiceWorker`
says `active: true` on an uncontrolled page; `connectSyncFsBridge` waits 3 s for a controller; `postHandshake`
sends no READY. With `serviceWorkerScope` the children go to `registration.active` and need no controller.

## Acceptance

A no-COI sandbox opened after a hard reload runs a child process and shows its preview, as after an ordinary
one; red without the fix. While the page has no controller, `capabilityReport` does not say
`toolchain.dev-hmr: working`.
