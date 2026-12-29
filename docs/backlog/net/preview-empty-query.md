---
area: net
status: draft
title: An address with an empty query (`/x?`) comes to the server without its `?`
created: 2026-12-29
why: a request to `/x?` arrives as `/x`; in Node, and in a page on localhost, `req.url` is `/x?`
user_story: As a developer whose server tells `/x?` from `/x`, I want `req.url` as Node gives it, but today the `?` is lost
sources: [docs/backlog/net/reference/preview-empty-query.patch, "parity against Node 24.16.0 and pages on Chromium 148, 2026-12-28"]
code: [packages/io/src/loopback.ts, packages/net/src/http/request.ts, packages/net/src/cross-realm/preview-request-headers.ts, packages/service-worker/src/route-preview.ts]
---

## Context

`URL.search` is `''` for both. So `fetch` and `http.get` of a program, a page of the preview (navigation, `fetch`, its `Referer`),
a raw `net` server and the registry's route lose the `?`: `/x?`, `/x?#h`, `/?`; `/x??` keeps one. No program is known to break on it.

## Next

The patch beside is the whole change with its rows (`queryOf` in io, seven places), written on #1910 and #1937 before they were in
`main` and accepted by the manager; it did not go in for want of a program that needs it. Measure `sw.js` (9 300 B gzip) and io's start set again.
