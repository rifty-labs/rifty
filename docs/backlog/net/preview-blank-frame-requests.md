---
area: net
status: draft
title: A request through the window of a blank frame leaves the preview
created: 2026-12-27
why: "a library that takes a clean `fetch` from a new `<iframe>` gets the host's page or a network error instead of the program's answer"
user_story: As a developer opening my server in the preview, I want `frame.contentWindow.fetch('/api/x')` to reach my server from a frame I just made, as in the browser beside Node, but today the browser sends it past the service worker
sources: ["Chromium 148 probe, 2026-12-27, COI and no-COI, main 3b8d00bf9f"]
code: [packages/net/src/cross-realm/preview-address-script.ts, packages/service-worker/src/preview-frames.ts]
---

## Context

```js
const frame = document.createElement('iframe');
document.body.append(frame);
await frame.contentWindow.fetch('/api/x'); // Node: the program's answer; the preview: the host's page
```

Chromium gives an `about:blank` window no `controller`: a new frame, `src="about:blank"`, a frame that
was a page before, `javascript:`, `document.write` into a frame, a navigation answered 204. So the service
worker never sees the request and only the page can carry it over. A `srcdoc` frame inherits from its
parent: it works in a page, not in a blank frame. Firefox 150 gives a blank window its page's
`controller`, and there the request reaches the program.
