---
area: net
status: draft
title: ClientRequest.write at an early response's 'end' returns false with `agent: false`
created: 2026-12-24
why: a server answering before the upload ends (413, 401) — Node's `req.write()` at the response's `'end'` still returns `true` (socket not yet destroyed), rifty's returns `false`; whether any client observes it is open (both drop the callback and close the request right after)
sources: [tools/node-parity-runner/cases/http/client-request-early-response.case.ts, docs/public/compat/http.md]
code: [packages/net/src/http/client-request.ts]
---

## Context

PR #1458 review (flake #1088), Node v24.16.0 against rifty, one program, server
`res.statusCode = 413; res.end(); req.resume()`, client `PUT` with `write('a')`, then inside
`res.on('end')`: `req.write('b', cb)`; printed 300 ms later:

| row | Node | rifty |
|---|---|---|
| `agent: false` | `sock.destroyed=false req.destroyed=false, write2 true, req close` | `… write2 false, req close` |
| `agent: false`, `req.socket.destroy()` first | `sock.destroyed=true req.destroyed=false, write2 false, req close` | as Node |
| keep-alive, `req.socket.destroy()` first | same as the row above | as Node |

Neither side calls `cb` in any row (no error either). Run: the program as a temporary
`tools/node-parity-runner/cases/http/*.case.ts`, `pnpm test:parity <name>`; diff only on row 1.
Parity `http/client-request-early-response` writes after `req 'close'` instead, so it does not pin
this row.

Dedup: `net/http-client-write-accounting` (the 64 KiB mark, callback timing) and
`net/http-objects-stream-lifecycle` (terminal events) — neither covers the return value after an
early response; no traps or declined-concept row.

## Question

What makes rifty's request count as not writable at the response's `'end'` while Node's socket is
still open (a not-kept-alive exchange's `'end'`/`'close'` order, compat `http.md` client socket row)?
Does a library pace an upload on it after an early response (form-data, got)?
