---
area: service-worker
status: draft
title: A sandbox opened after a hard reload has its preview and child processes
created: 2026-12-23
why: "Chromium gives a hard-reloaded page no controller beside an active service worker. Workbench asks that worker to claim the page (`SW_CLAIM`); `createSandbox` does not."
user_story: "As an embedder's user, I want the page to work after Shift+Reload, but by the code the sandbox then opens without preview and child processes."
sources: [https://github.com/rifty-labs/rifty/pull/1207]
code: [packages/service-worker/src/register.ts, packages/service-worker/src/sync-fs-bridge.ts, packages/service-worker/src/preview-bridge.ts, packages/rifty/src/sandbox-service-worker.ts]
---

## Context

Read in the code, not run: `registerServiceWorker` returns at once when `registration.active` exists, so
`bootServiceWorker` says `active: true` on an uncontrolled page. `connectSyncFsBridge` then waits 3 s for a
controller and the sandbox warns `no-COI children unavailable`; `postHandshake` sends no READY, so the
preview has no owner. With `serviceWorkerScope` the peer is `registration.active` and the page need not be
controlled.

## Acceptance

A no-COI sandbox opened after a hard reload (`Page.reload`, `ignoreCache`) runs a child process and shows its
preview; red without the fix.
