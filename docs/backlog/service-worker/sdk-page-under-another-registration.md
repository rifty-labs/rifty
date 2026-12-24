---
area: service-worker
status: draft
title: A sandbox on a page another registration's service worker covers has its children and preview
created: 2026-12-24
why: "The SDK registers at `/`, but a registration with a longer scope wins the page: children depend on where the Worker's script lies, a preview does not load."
sources: [https://github.com/rifty-labs/rifty/pull/1438]
code: [packages/rifty/src/sandbox-service-worker.ts, packages/service-worker/src/sync-fs-bridge.ts]
---

## Context

Chromium, no-COI SDK, 2026-12-24. The host has rifty's own `sw.js` registered at a longer scope that holds the
page, the SDK registers its default `/`. The child bridge shakes hands with the page's controller:

| toolchain Worker URL | child |
|---|---|
| inside the host's scope | runs |
| `blob:` | runs |
| outside it | ends with 1 after 30 s, while `capabilityReport` says `child_process.spawn: working` |

- Preview: `No client to serve preview port …`; `capabilityReport` says `toolchain.dev-hmr: degraded`.
- Hard reload: `/` cannot claim the page, a longer scope wins it; the sandbox opens after 3.1 s without children, the
  report says so.

Tried in #1438 and taken out: the registered service worker for every child on such a page. It mended the third row and
broke the first two. The bridge has to follow the registration that intercepts the Worker's own URL.

## Question

Is there a host with such a layout? If so: which registration serves children and preview, and who says it when none can.
