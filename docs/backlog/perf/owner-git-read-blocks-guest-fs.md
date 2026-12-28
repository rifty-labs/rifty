---
area: perf
status: draft
title: Workbench Git refreshes block guest synchronous filesystem calls
created: 2026-12-16
why: A Vite child waited over a second for a stat while the owner refreshed Git status.
user_story: As a developer running a dev server in the Workbench, I want filesystem queries to return promptly while the Git panel refreshes, but today a single query can wait for several full reads.
sources: [PR #811, ADR-0599, tests/browser-unit/vite-at-root.spec.ts, docs/backlog/perf/child-fs-write-publication-coalescing.md]
code: [packages/workbench/src/workers/playground-session-tools-owner.ts, packages/workbench/src/workers/workbench-project-vfs.ts, packages/runtime-js/src/ipc/fs-handlers.ts, packages/runtime-js/src/ipc/sync-rpc-fs.ts]
---

## Context

Main `2673b8888`, Node 24.16.0, COI Chromium, ephemeral project, four CPUs on a shared host.
Run `pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/vite-at-root.spec.ts:194 -g 'watched dev server at root /' --workers=1`.
Time `SyncRpcFsSync` calls around the exchange and automatic reads from
`refreshInRead` through `settleSuccessfulRefresh` with `Date.now()`.
Diagnostic timestamps in ms relative to the first row's start, one run of `vite --debug hmr`:

| Guest call | Start–end | Wait | Owner Git read and publication |
|---|---|---|---|
| `statOrNull(node_modules/vite/dist/node/chunks/config.js)` | 0–1041 | 1041 ms | 0–1041 |
| `lstat(node_modules)` | 3057–5746 | 2689 ms | 3062–3908, 3914–4647, 4651–5731 |

The guest blocks in `waitReply`. Reads bypass the write guard but share the
owner event loop with Git. `readConsistent` also closes project mutation
admission and takes a package queue slot. Coalescing changes how often this
happens. Even one refresh can delay a query.

A watcher meets it at each edit (2026-12-27, PR #1821, one trace, Chromium of Playwright): 20 200 project files, no
`.gitignore`, one write a second; status holds the owner for 250–450 ms, and a look of `@parcel/watcher` that needs 5 ms
waits 300–360 ms for its first request. The longest garbage collection on either thread was 17 ms.

## Question

How can automatic Git reads leave guest calls responsive while retaining a
consistent full answer and progress under continuous writes? A separate Worker
with a stable read view is an option. Copy cost and consistency remain open.
