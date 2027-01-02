---
area: net
status: draft
title: "`fetch` with a body to a server of the same process that answers 413 with `Connection: close`, unread, fails `fetch failed`"
created: 2027-01-02
why: "Node gives the program the 413; here it gets `TypeError: fetch failed` (`ERR_INVALID_STATE`), so an upload client never sees why the server refused it (S4, loud)"
sources: ["C70 (fixes-3), found checking #1991 → #1995 → #1996 against Node 24.16.0: C07/early-answer/ in the fixes-3 evidence (436-cell matrix, main 821a0b47a4)", "rerun 2027-01-02 on main 378cd93797: Node 24.16.0, Chromium COI, parity runner (docs-records-0102/verify in the fixes-3 evidence)", ADR-0676]
code: [packages/runtime-js/src/builtins/fetch/dispatcher.ts, packages/net/src/http/registry-route.ts]
---

## Context

A program's server answers without reading the body, `Connection: close`:

```js
const server = http.createServer((req, res) => res.writeHead(413, { connection: 'close' }).end('too large'));
server.listen(0, '127.0.0.1', async () => {
  await fetch(`http://127.0.0.1:${server.address().port}/`, { method: 'POST', body: Buffer.alloc(1024) });
});
```

| body, same process | Node v24.16.0 | rifty, Chromium COI (main `378cd93797`; no-COI alike on `821a0b47a4`) |
|---|---|---|
| `Buffer` or string of 1 KB or 1 MB | 413 | `TypeError: fetch failed`, cause `ERR_INVALID_STATE` `Invalid state: Controller is already closed` |
| empty; a `Blob` | 413 | 413 |
| 1, 2, 4, 16 such requests at once | 413 each | `ERR_INVALID_STATE` each |
| no `Connection: close`; the server reads the body first; `http.request` | 413 | 413 |

The server in a child process: as Node (matrix, `821a0b47a4`). The parity runner (Node host) fails only requests at once:
of 2, 4 or 16 one gets the 413, the others `ERR_INVALID_STATE`; one alone gets it. Repro: `C07/early-answer/repro-fetch-close/program.cjs`,
runner case `fetch-413-close.case.ts` beside it (its `Blob` rows fail in the runner alone, `AssertionError`, in Node 413).

Not checked: a preview page's `fetch` or form upload, `https`, `got`/`undici.request`, bodies over 16 MB, Express 4. Where in
the code: not traced; near the closing of the request body's stream controller when the answer ends the connection early.

Dedup: `http-request-body-past-its-head` is `http.request`'s `end(body)` and `pipeline` to such a server (#2310), not
`fetch`; `fetch-early-answer-hides-length-mismatch` is a streamed body past its `content-length`;
`http-client-write-after-early-response` is `write()`'s return after the answer.
