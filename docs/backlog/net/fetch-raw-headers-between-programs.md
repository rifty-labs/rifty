---
area: net
status: draft
title: The program's `fetch` to a server of the project sends its header names lower-cased and sorted, and takes no status above 599
created: 2026-12-28
why: "a server that reads `rawHeaders` sees another order and case than in Node; a `600` is `UND_ERR_SOCKET`, where Node's `fetch` gives the answer"
sources: ["tests/fixtures/http-requests.ts `PROJECT`, the `fetch` lines against live Node v24.16.0, 2026-12-28"]
code: [packages/net/src/http/exchange.ts, packages/net/src/port-exchange.ts]
---

## Context

`http.request` carries both since `PortRequest.target`. `fetch` comes through io's `registerHttpExchange` with undici's
own header list, then goes the way of a `Request`: with a `target` it would keep them. The answer above 599 needs a
`Response` made as undici makes it, not by its constructor.
