---
area: net
status: draft
title: A preview page's Worker started by its address has no WebSocket to the project's server
created: 2026-12-27
why: the bridge script goes into HTML answers and, from the page, into a Worker made from a `blob:`; `new Worker('/worker.js')` and `new Worker(new URL('./w.js', import.meta.url))` get neither, so `new WebSocket('ws://localhost:<port>')` there fails where Node's server answers
user_story: As a developer of a page that keeps its socket in a Worker file, I want it to connect in the preview as on localhost, but today it gets `error` and 1006
epic: fault-honest-sw-preview
code: [packages/net/src/ws/browser-client-script.ts, packages/net/src/cross-realm/preview-html-inject.ts, packages/service-worker/src/route-preview.ts]
---

## Context

ADR-0189 covers documents, and Workers of a page from a `blob:` (its §5). A Worker by address is a
request like any other: the service worker sees `request.destination` `worker` or `sharedworker`, the
place that answers the preview (`registerPort`'s asker) puts the script into HTML alone.

Its text has to go in front of the program behind its directives: `"use strict"` stays the first
statement of a classic script; in a module an `import` before it runs first by itself.

## Next

Give the Worker's answer the script. Row: `tests/browser-unit/preview-sockets.spec.ts` with a Worker, a
module Worker and a SharedWorker by address beside live Node, and the no-COI twin. Then the compat line
"WebSocket of a page in the preview" loses its exception. A Worker from a `data:` address has an opaque
origin and reaches no channel of the page: it stays an exception.
