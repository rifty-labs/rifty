---
area: net
status: draft
title: "`http.request` over the program's own socket refuses a header value with a Latin-1 letter that Node sends"
created: 2027-01-02
why: "An upload with `Content-Disposition: attachment; filename=\"café.txt\"` through `createConnection`, an own Agent, msw or nock fails `ERR_INVALID_CHAR` and writes nothing; Node sends it"
sources: ["C20, from the audit of 2026-12-29, graded reproduced: r-net-2/cases/c20/latin1-header.case.ts of the audit; rerun on main 6221840470, parity runner, Node 24.16.0 (docs-records-0102/c20 in the fixes-3 evidence)"]
code: [packages/net/src/http/client-request.ts, packages/runtime-js/src/node-http-parser/carry.ts]
---

## Context

`http.request(…, { createConnection })` (or an Agent of the program's), then
`setHeader('Content-Disposition', 'attachment; filename="café.txt"')` and `end('abc')`:

| the socket | Node v24.16.0 | rifty |
|---|---|---|
| given at once | `'finish'`, 137 bytes written | `end()` throws `ERR_INVALID_CHAR`, 0 bytes |
| given later | `'finish'`, 137 bytes | `'error'` `ERR_INVALID_CHAR`, 0 bytes |

ASCII and `filename*=UTF-8''…` go as in Node; a plain `http.request` to the project's server sends it (its server
reads `café.txt`, Node's a mangled name: declared in compat `http.md`). By reading: the headers go to `_storeHeader`
as pairs (`carry.ts`) and are checked a second time after Node's Latin-1 conversion. msw 2 and nock 14 on this path:
inferred from compat, not run.
