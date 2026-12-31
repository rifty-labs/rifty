---
area: service-worker
status: draft
title: A page's streaming upload reaches a preview server over HTTP/1.1, where Chromium refuses to send it
created: 2026-12-31
why: "the preview's server receives a streamed `fetch` body that Chromium refuses to send to the same server: a page may depend on what fails outside the preview"
user_story: As a developer whose page uploads with `fetch(url, { body: stream, duplex: 'half' })`, I want the preview to fail it as Chromium does on an HTTP/1.1 server, but today the preview's service worker reads it whole and the server gets it
sources: ["#2201 (branch t3/flake-2201-next-https-hot-update), 2026-12-31: `tests/fixtures/https-resend/server.cjs` (scene `reused`, `/drop?id=s`) and a page `fetch('/drop?id=s', { method: 'POST', body: new Blob(['stream']).stream(), duplex: 'half' })`; Node 24.16.0 + Chromium 148.0.7778.96 on the host, COI Workbench browser-unit preview on main 14f2e6d2cf"]
code: [packages/service-worker/src/route-preview.ts]
---

## Context

Same server, same page script.

- Chromium 148 → Node 24.16.0 `https.createServer` (HTTP/1.1, ALPN `http/1.1`): the `fetch` rejects, console
  `net::ERR_ALPN_NEGOTIATION_FAILED`; the server sees no request.
- rifty's preview: the server sees `POST /drop#s stream`, the whole body. `routePreview` reads every non-GET/HEAD
  body with `request.arrayBuffer()` (`route-preview.ts:163`) before it posts the request to the owner.

The page gets a failure in both: `/drop` closes the connection unanswered. A stream to a route that answers is not
measured; nor a plain `http.createServer`, nor `http2.createSecureServer` (over h2 Chromium may send it).
