---
area: net
status: draft
title: A preview page's WebSocket to `app.localhost` or `localhost.` does not reach the project
created: 2026-12-27
why: only `localhost` itself, 127/8, `[::1]` and `0.0.0.0` are taken for the project's servers, so a project with subdomains gets the browser's own socket, `error` and 1006; Chromium takes every `*.localhost` for this machine
user_story: As a developer of a project with subdomains, I want `ws://app.localhost:<port>` of its page to reach its server in the preview as on localhost, but today it gets `error` and 1006
epic: fault-honest-sw-preview
sources: [ADR-0702]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

Found in the review of ADR-0702, Chromium beside Node 24.16.0: `ws://localhost.:B` and
`ws://app.localhost:B` reach the server on B, which is told that name in `Host`. Here
`isLoopbackHostname` leaves them to the native `WebSocket`. Older than ADR-0702.

The same place: `ws://…/path#fragment` throws `SyntaxError` in Chromium, here the socket opens.

## Next

Rows beside live Node in `tests/browser-unit/preview-sockets.spec.ts` and its no-COI twin, for the three.
The HTTP side has its own list of loopback names (ADR-0676): look whether a page's and a program's
requests to `app.localhost` are the same gap before the socket's list grows alone.
