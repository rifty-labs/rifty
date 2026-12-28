---
area: service-worker
status: draft
title: Some requests of a preview page are answered by the host's server, not by the program
created: 2026-12-27
why: "above the usual: the page gets a wrong answer with 200, not an error. `fetch('/api')` in a `blob:` document reads the host's own HTML as the program's answer"
user_story: As a developer whose page renders into a frame of its own, I want its requests to reach my server, as on localhost, but the host's server answers them
sources: ["Chromium 148 beside live Node 24.16.0, COI, 2026-12-27: t3/preview-location cb53941068"]
code: [packages/service-worker/src/preview-frames.ts, packages/net/src/cross-realm/preview-address-script.ts]
---

## Context

**Documents a page makes itself.** Each has `fetch(origin + '/plain')` and a link to `origin + '/landed'`; Node
answers all. In the preview:

| Document | `fetch` | a click on the link |
|---|---|---|
| `srcdoc` | program | program |
| `srcdoc` in a shadow root | **host** | **host** |
| `blob:` in a frame | **host** | program |
| `document.write` into a frame | **host** | program |
| `window.open('')`, then `document.write` | **host** | **host** |
| `window.open(blobUrl)` | **host** | **host** |

The worker knows such a client neither by its address nor by a page that names it.

**`object` and `embed`.** With a page of the program (`<object type="text/html" data="/page">`, `<embed src="/page">`)
they show the host's own page inside the program; an `iframe` shows the program's (Chromium 148, COI, 2026-12-27).
Another cause: the Fetch standard sends the requests of `object` and `embed` past the service worker, so nobody is asked.

## Next

RED first: these ways as rows beside live Node, COI and no-COI. A page that puts its script into the windows it makes
(planned for `WebSocket` in the same documents) could name them to the worker.
