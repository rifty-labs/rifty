---
area: net
status: draft
title: "A preview page's `new WebSocket('ws://…/path#fragment')` opens"
created: 2026-12-27
why: Chromium throws `SyntaxError` for an address with a fragment, so a page that works in the preview fails in the user's browser
epic: fault-honest-sw-preview
sources: [ADR-0702]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

Found in the review of ADR-0702, Chromium beside Node 24.16.0. Older than ADR-0702. The other half of that
finding, a page's `ws://app.localhost:<port>`, is settled: `*.localhost` is outside (ADR-0676 §1).

## Next

A row in `tests/browser-unit/preview-sockets.spec.ts` and its no-COI twin, then the check in `toWsUrl`.
