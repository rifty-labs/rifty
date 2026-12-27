---
area: service-worker
status: draft
title: Some requests of a preview page are answered by the host's server, not by the program
created: 2026-12-27
why: "above the usual: the page gets a wrong answer with 200, not an error. `<a href=\"/export.csv\" download>` saves the host's own HTML as the file, and `fetch('/api')` in a `blob:` document reads it as the program's answer"
user_story: As a developer whose page exports a file or renders into a frame of its own, I want its requests to reach my server, as on localhost, but the host's server answers them
sources: ["Chromium 148 beside live Node 24.16.0, COI, 2026-12-27: `<a download>` on main 3c2e5a51c2, the rest on t3/preview-location cb53941068"]
code: [packages/service-worker/src/preview-frames.ts, packages/net/src/cross-realm/preview-address-script.ts]
---

## Context

**A link with `download`.** Chromium does not show the click to a service worker: a worker that answers every
request is passed by, and the file is what the network has. The same address with `content-disposition: attachment`
and no `download` goes through the worker and is right.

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

## Next

RED first: these ways as rows beside live Node, COI and no-COI. A page that puts its script into the windows it makes
(planned for `WebSocket` in the same documents) could name them to the worker; the link needs the page to load the
file itself, or an address the network has it at.
