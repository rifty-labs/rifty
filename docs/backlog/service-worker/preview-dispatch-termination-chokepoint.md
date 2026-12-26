---
area: service-worker
status: draft
title: A preview in its own tab waits for ever if the playground's page goes before the head
created: 2026-07-05
why: "the service worker waits for the page's reply without hearing that the page is gone; a preview inside the page goes with it, one opened in a tab of its own does not"
user_story: As a developer with the preview in its own tab, I want a request under way to fail when I close the playground, but today the tab keeps loading until Chromium's limit of about 5 minutes
epic: fault-honest-sw-preview
code: [packages/service-worker/src/route-preview.ts]
---

## Context

Everything behind the page settles by itself since ADR-0688: a server that throws, closes its port, or whose process is
ended by a signal, `exit()` or Stop; a request to a port nobody has. One the server never answers waits, as in a browser.

What is left is `routePreview`'s wait for `channel.port1.onmessage`. A `MessagePort` says nothing when its other end dies.

Found by reading, not measured: the page reloaded or closed with a request under way from another tab. ADR-0271
§Correction names the same rest.

## Question

Can the service worker ask, as the exchange between processes does, whether the page lives: a Web Lock the page holds,
its name in the ready frame? RED first: two tabs, a server that answers after 5 s, the first tab closed in between.
