---
area: service-worker
status: draft
title: A preview page's HTTP requests carry no Origin, Referer or Sec-Fetch-* of localhost
created: 2026-12-27
why: a program that checks where a request came from (Server Actions of Next, form posts of SvelteKit, CSRF middleware) compares `Origin` with `Host`; the preview gives none, or the site's
user_story: As a developer of a program that checks `Origin`, I want its forms and posts to be accepted in the preview as on localhost, but today it gets no `Origin`, or one of another site
epic: fault-honest-sw-preview
sources: [ADR-0702]
code: [packages/service-worker/src/route-preview.ts, packages/service-worker/src/protocol.ts]
---

## Context

ADR-0702: a preview page lives on `http://localhost:<port>`. Its sockets say so, its requests in `Host`
alone. Measured 2026-12-27, 13 kinds of request, Chromium 148, COI preview beside Node 24.16.0:

| | on localhost | in the preview |
|---|---|---|
| `Host` | `localhost:<port>` | the same |
| `Origin` of `fetch`/XHR `POST`, `PUT`, `DELETE` | `http://localhost:<port>` | none |
| `Origin` of a form's `POST` | `http://localhost:<port>` | the site's |
| `Referer` | the page's address | none |
| `Sec-Fetch-Site`, `-Mode`, `-Dest` | as the request | none |

## Next

The next change after ADR-0702's sockets, in the Service Worker. What it is held to:

- The 13 kinds beside live Node, COI and no-COI; a Server Action of Next and a `POST` form of SvelteKit
  as real projects, each first shown refused.
- `Origin: null` where Chromium sends it (a form that shows no referrer) stays; a sandboxed frame's
  requests never reach the Service Worker (compat). A request without `Origin` in Chromium stays without.
- A page of port A asking port B: `Origin` is A's, `Sec-Fetch-Site` as Chromium's for two ports.
- The author of a request is its client, not the address it asks. Author unknown: no invented localhost;
  a row with a foreign source.
- A header the program may not set in Chromium does not pass by us.
