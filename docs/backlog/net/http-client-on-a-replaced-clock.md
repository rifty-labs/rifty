---
area: net
status: draft
title: "node:http to another process of the project gets no answer while setTimeout is replaced"
created: 2026-12-28
why: "a test that fakes setTimeout (sinon, jest) and asks a server in another process waits for ever, until it moves the clock; Node's client has timers of its own"
sources: [docs/adr/net/0731-without-a-table-of-ports-a-listening-process-holds-its-port-s-web-lock.md]
code: [packages/net/src/http/client.ts, packages/net/src/cross-realm/loopback.ts]
---

## Context

2026-12-28, Chromium, no-COI, `main` and PR #1846 alike: `globalThis.setTimeout` replaced by one that never
runs, then `http.get` to an idle server of a child. Node 24.16: the response. rifty: nothing in 2.5 s.
Guest `fetch` to the same server is answered. COI was not run.

## Question

Which timer of the client is the program's. Take the host's as the module loads, as `port-claim.ts` does.
