---
area: net
status: draft
title: "`app.localhost`, `localhost.` and `[::]` are not the project's: a program or a preview page asks the user's machine"
created: 2026-12-27
why: only `localhost` itself, 127/8, `[::1]` and `0.0.0.0` are taken for the project's servers, so `fetch`, `http`, the global `WebSocket` of a program and a page's own socket go past the project's server; Chromium takes every `*.localhost` for this machine
user_story: As a developer of a project with subdomains, I want `ws://app.localhost:<port>` of its page to reach its server in the preview as on localhost, but today it gets `error` and 1006
epic: fault-honest-sw-preview
sources: [ADR-0702, ADR-0676, "measured against Node v24.16.0, 2026-12-28"]
code: [packages/net/src/ws/browser-client-script.ts, packages/io/src/loopback.ts]
---

## Context

Found in the review of ADR-0702, Chromium beside Node 24.16.0: `ws://localhost.:B` and
`ws://app.localhost:B` reach the server on B, which is told that name in `Host`. Here
`isLoopbackHostname` leaves them to the native `WebSocket`. Older than ADR-0702.

The same place: `ws://…/path#fragment` throws `SyntaxError` in Chromium, here the socket opens.

A program's `fetch` in Node on Linux reaches its own server at `[::]`, `[::ffff:0.0.0.0]`, `localhost.` and
`app.localhost` alike, with that name in `Host`; `isLoopbackHost` has none of the four.

## Next

Rows beside live Node in `tests/browser-unit/preview-sockets.spec.ts` and its no-COI twin, for the three.
One change of both lists, with a parity row per caller: `fetch`, `http.request`, the global `WebSocket`.
