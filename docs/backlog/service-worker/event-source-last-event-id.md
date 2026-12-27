---
area: service-worker
status: draft
title: An EventSource in the preview connects again without Last-Event-ID
created: 2026-12-27
why: "a server that sends `id:` and resumes from `last-event-id` gets no such header from the preview: what it sent while the page was away is missed, without a word"
user_story: As a developer of a feed that resumes, I want the next connection of an `EventSource` to carry `last-event-id`, as in a browser on Node, but in the preview it carries none
sources: ["PR #1722 review, 2026-12-27: Chromium 148, COI and no-COI, against live Node 24.16.0"]
code: [packages/service-worker/src/route-preview.ts, packages/net/src/cross-realm/preview-html-inject.ts]
---

## Context

The server sends `id: 7` and ends the stream. On Node the next request has `last-event-id: 7`. In the preview it has
not: Chromium does not show the header to a service worker (`event.request.headers`), nor does it send it when the
worker fetches the same request itself.

`forEventSource` sees the stream go by, but not which `EventSource` of a page asks again: two on one URL look the same.

## Next

RED first: a row in `tests/fixtures/preview-streams`, live Node beside it. The page's own script (ADR-0189) could wrap
`EventSource` and put the id where the service worker finds it; an `EventSource` in a page's worker stays without.
