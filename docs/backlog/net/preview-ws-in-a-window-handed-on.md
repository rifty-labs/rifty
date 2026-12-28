---
area: net
status: draft
title: A window of a preview page that another document takes over keeps something of the page before
created: 2026-12-27
why: Chromium gives the window of an empty document to the next one, and the page that holds a frame puts the bridge into the documents the frame makes; both know the port of the page before
user_story: As a developer with two servers in a project, I want a page of the second one in a frame of the first to reach only its own server, but in rare ways its sockets go to the first
sources: ["review of t3/preview-script-documents, stands on Chromium 148, no-COI, 2026-12-27"]
code: [packages/net/src/ws/browser-client-script.ts]
---

## Context

1. A page of port 4000 in a frame or window of a page of port 3000 turns itself into a `blob:` of its own: the page of
   3000 puts the script in, so `ws://<site>/…` there goes to 3000, with its `Origin`. Declared in `docs/public/compat/http.md`.
2. A socket the page of 3000 opens in the empty document of a frame created with an address of 4000 stays open after the
   page of 4000 has taken the window. On localhost the browser closes it with the document.
3. Eight `open(blobUrl)` in one task: each document has the bridge, an empty frame a script of it adds at once often has
   the browser's own `WebSocket` (14 of 16). A second `blob:` set to such a window 60 ms later: 6 of 8 without.

## Next

RED first. For 1 the script of the page that leaves has to go in, not the one of the page that holds the frame.
