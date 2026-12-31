---
area: net
status: draft
title: A server does not hear that the page left a preview request before its head
created: 2026-12-25
why: "a long poll the page gave up goes on in the server: `res` gets no `'close'`, so its timer or query runs to the end and then answers nobody"
user_story: As a developer opening my server in the preview, I want `res.on('close')` when the page aborts a pending request, as in Node, but today only a reply that has begun is closed
sources: ["PR #1065 review, 2026-12-25: Chromium against live Node v24.16.0 beside the preview, COI and no-COI; the same with main's `packages/net` and `packages/io`", "#2201, 2026-12-31: an `https.createServer` too, its handler `res.on('close')` of a request it never answers, the page's `fetch` aborted once the server had it: Node 24.16.0 + Chromium 148 have the `'close'`, the COI preview on main 14f2e6d2cf none"]
code: [packages/net/src/cross-realm/preview-port.ts, packages/service-worker/src]
---

## Context

```js
http.createServer((req, res) => {
  const t = setTimeout(() => res.end('late'), 5000);
  res.on('close', () => clearTimeout(t));
});
```

The page: `fetch('/preview/<port>/', { signal })`, aborted after 150 ms. Both pages get `AbortError`;
500 ms later the server on Node has had `'close'`, here nothing. A client in the same process is as
Node (`http.get`, then `req.destroy()`).

Chromium 148 does not tell the service worker: `event.request.signal` stays silent when the page aborts before the
head (measured without DevTools, 2026-12-26). From the page's bridge on the abort travels (`preview-port.test.ts`), so
what is missing is only a sign from the browser. A body that has begun is cancelled, and the server hears that.

So a request the page gave up can still reach an `https.Server` twice (by the code of `https-page.ts`, not measured): its
used connection lost unanswered, it goes again, where Chromium has dropped it.
