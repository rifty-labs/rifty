---
area: playground
status: draft
title: The preview panel says LIVE over the bridge's own error page
created: 2026-12-28
why: a frame that got the bridge's 502/503 page counts as a loaded page, so the pill says the preview is live
sources: [tests/e2e/preview-late-document.spec.ts]
code: [apps/playground/src/components/PreviewPanel.tsx, packages/service-worker/src/route-preview.ts]
---

## Context

Finding. `committed()` in `PreviewPanel.tsx` asks only whether the frame left `about:blank`. A server
that answers the probe and then closes the document's connection gives the frame the bridge's 502 page:
its text names the cause and stays readable, but the pill says `LIVE` (`/drop` in the spec).

The host cannot tell that page from a program's own 502/503: the answer's headers are out of its reach.
A `Server-Timing` name set by the Service Worker works (tried in #1905, taken out: bytes of `sw.js` and a
protocol name for the pill alone). The page itself must stay visible whatever the pill says.
