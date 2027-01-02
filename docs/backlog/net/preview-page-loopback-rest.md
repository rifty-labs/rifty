---
area: net
status: draft
title: What of a preview page's requests to its project's loopback ports still reaches the user's machine
created: 2027-01-02
why: "a page that shows another port of its program in an `<iframe>`, or asks it from a Worker's Worker, gets the user's machine or nothing, where on localhost that server answers"
sources: ["C72 battery and its review, Chromium 148 beside Node 24.16, COI and no-COI, http and https sites: fix/ and review/ in the fixes-3 evidence of C72"]
code: [packages/service-worker/src/preview-bridge.ts, packages/service-worker/src/preview-frames.ts]
---

## Context

C72 sends a preview page's `fetch`, XHR, subresources and Workers by `http://localhost:<port>` of its project into the
project. Measured beside Chromium with real Node servers, these still go to the user's machine (an error, or another
program's answer), on `main` too:

- **`<iframe src>` and `<object data>`** at such an address: the browser asks no service worker for a page of another
  origin. Nothing of the program is shown.
- **A synchronous `XMLHttpRequest`**: Chromium shows it to no service worker.
- **A Worker started by a Worker**: its `fetch` and `importScripts`; the service worker takes it for the host's.
- **A frame with `sandbox` and no `allow-same-origin`**: it has no service worker.
- **A server outside the project that redirects to a port of it**: the browser follows below the service worker.
- **`https://localhost:<port>`** of a project's TLS server (by reading: the service worker takes `http:` alone).

While the page's own port is closed (its server restarts) or another tab listens on it too, its requests to the project's
other ports fail: the service worker knows a page's project by that port alone. On localhost those servers answer.

A link or a form to a loopback port the project does not listen on goes to the user's machine, a `WebSocket` to the
same port does not (1006, nothing heard).

## Question

Does a page's request to a loopback port that is not the project's go to the machine (as now for `fetch` and links),
or fail as a guest's does (`ECONNREFUSED`, ADR-0676), for every way alike?
