---
area: net
status: draft
title: What of a preview page's loopback requests still reaches the user's machine, or is not measured
created: 2027-01-02
why: C72 sends a preview page's requests to its project's ports by `http://localhost:<port>` into the project; around it three ways were left as they were or are unmeasured, and on a public site Chromium's Local Network Access decides for the rest
sources: ["C72 battery, Chromium 148 beside Node 24.16, COI and no-COI, http and https sites: fix/ in the fixes-3 evidence of C72"]
code: [packages/service-worker/src/preview-bridge.ts, packages/service-worker/src/preview-redirect.ts]
---

## Context

- **A public `https:` site.** A request of the page to a loopback port the project does not listen on leaves the
  browser, and Chromium's Local Network Access refuses it without a permission (measured: `Failed to fetch`,
  "Permission was denied for this request to access the `loopback` address space"; headless asks nobody). With it,
  the user's machine answers. A real Chromium asks the user, for rifty's site; not seen.
- **A link or a form to a loopback port the project does not listen on** goes to the user's machine (the witness
  hears it), a `WebSocket` to the same port does not (1006, nothing heard). ADR-0676: the guest's loopback is the
  project; Node's browser on localhost reaches that port's server.
- **Not measured:** `https://localhost:<port>` of a page (the project's TLS server, ADR-0739), a `SharedWorker`'s
  requests, `<iframe src>` and `<object>` at such an address, Firefox and WebKit.

## Question

Does a page's request to a loopback port that is not the project's go to the machine (as now for `fetch` and links),
or fail as a guest's does (`ECONNREFUSED`, ADR-0676), for every way alike?
