---
area: toolchain-build
status: draft
title: Restore Service Worker network traces in Playwright lanes after Chromium fixes stopped-target inspection
created: 2026-10-26
why: Chromium aborts on trace-body inspection after a Service Worker stops; every lane that traces and runs SWs omits SW network telemetry until the upstream fix ships
sources: [https://github.com/chromium/chromium/commit/62c64507867e537d7024ae565d0f893ee5a64843, https://github.com/vanilla-wave/rifty/actions/runs/40233130360, https://github.com/rifty-labs/rifty/issues/1006]
code: [playwright.browser-unit.config.ts, playwright.config.ts, playwright.prod.config.ts, playwright.hosted.config.ts, playwright.no-coi.config.ts, tests/browser-unit/service-worker-trace.spec.ts]
---

## Context

Linux Chromium 148: a native HTTP 403 stops the SW before Playwright's trace
recorder sends `Network.getResponseBody`. `NetworkHandler::GetResponseBody`
CHECKs the cleared `storage_partition_`; browser exits SIGTRAP. No rifty code
needed: the real-HTTP regression reproduces it with fresh browser contexts.
Native gdb stack and RED/GREEN evidence live on the repair PR.

Upstream `62c64507867e` removes the invalid CHECKs. Checked 2026-10-26:
Playwright 1.64.1's Chromium 156.0.8078.4 still contains them; upgrading to that
stable release does not remove the cause.

Second trigger (#1006, no-COI `reference-host-open`, Chromium 148.0.7778.96):
a SW registration that fails (script answered `200 text/html`) overlapping a
module Worker's load. Locally, under 4 CPUs: 2/100 browser SIGTRAP; minimal pair
(register + `new Worker` at once) 6/36, 0/36 with the flag, 0/36 with trace off.
No user impact: no crash without the trace recorder. The spec now registers the
served `/sw.js`, so it no longer exercises this trigger.

Lanes setting Playwright's `PLAYWRIGHT_DISABLE_SERVICE_WORKER_NETWORK`:
browser-unit (2026-10-26), e2e, e2e-prod, e2e-hosted, no-coi (#1006). Landing
and browser-floor run no SW. Lost meanwhile in those lanes: requests made by a
SW target (its script, its own `fetch`) are absent from traces, from
context/page `request` events and from `route` interception. Native SW
registration, activation, fetch handling, page/worker network (including
requests a SW intercepts or lets through), DOM snapshots, screenshots, action
traces and all assertions remain. No test in those lanes observes or routes a
SW-target request (checked 2026-12-23: rifty and playground SWs call no
`fetch`). A test-observer limitation, not a runtime gap.

## Next

Owner: toolchain maintainer. Trigger: the locked Playwright Chromium includes
upstream `62c64507867e` (or its backport). Remove the flag/TODO from every
lane config above, run `service-worker-trace.spec.ts` plus `sandbox-support.spec.ts`
on Linux with normal tracing; delete this draft after green CI. Until then the runtime
support verdict must continue to observe native SW failures.

Dedup: no existing item for crbug 573662744 / stopped-SW response-body tracing
in backlog, traps or declined ADR concepts (2026-10-26).
