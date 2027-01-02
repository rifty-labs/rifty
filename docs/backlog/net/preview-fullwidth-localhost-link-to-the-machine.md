---
area: net
status: draft
title: A preview page's link or form to `http://ｌocalhost:<port>` (a full-width letter) reaches the user's machine, not the project
created: 2027-01-02
why: ADR-0676 makes a guest's loopback the project, which listens on that port; the navigation or the form's POST goes to whatever the user's machine runs there instead, and the program hears nothing
sources: ["C07 review, Chromium 148 COI, main d6488c5f3f: C07/review/preview/rv-base.txt; rerun on main 378cd93797 with what the frame shows: docs-records-0102/verify/c07-fullwidth.spec.ts, c07-fullwidth.txt, both in the fixes-3 evidence", ADR-0676]
code: [packages/net/src/cross-realm/preview-address-script.ts, packages/service-worker/src/preview-bridge.ts]
---

## Context

A page of the preview, the project's server on `PORT`, a witness server on the machine's own `PORT`:

| from the page to `http://ｌocalhost:PORT` | rifty | the other ten spellings C07 tried (`localhost`, `127.1`, `0x7f.1`, `LOCALHOST`, `localhost.`, `%6Cocalhost`, …) |
|---|---|---|
| a link | the machine hears `GET /link`; the frame shows Chromium's error page | the project |
| a form (POST) | the machine hears `POST /form`; the same error page | the project |
| the project's server redirects there | 502 `socket hang up` | the project |
| `WebSocket` | closes 1006 | the project |

The program is told nothing. Repro: the probe spec above (a link, a form, a redirect and a `WebSocket` to a spelling, with
`loopbackWitness` at the same port; its answer has no COEP header, one that has it was not tried). no-COI not run.
