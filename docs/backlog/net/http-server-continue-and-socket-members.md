---
area: net
status: draft
title: An `Expect: 100-continue` request waits for a 100 the server never sends; `destroySoon` and a raw socket's `setTimeout` are missing
created: 2026-12-23
why: a client that waits for `'continue'` before its body never sends it, so the request and `server.close()` hang; `req.socket.destroySoon()` and `net.Server` `socket.setTimeout()` are a `TypeError`
user_story: As a developer whose client sends `Expect: 100-continue` (an S3 upload), I want the upload to go on as in Node, but today it stops at the head
sources: ["PR #1027 review round 5, 2026-12-23, Node v24.16.0"]
code: [packages/net/src/http/server.ts, packages/net/src/http/client-request.ts, packages/net/src/http/server-socket.ts, packages/net/src/net.ts]
---

## Context

| program | Node | rifty |
|---|---|---|
| `POST` with `expect: 100-continue`, body sent on `'continue'` | `continue`, 200, `close()` finishes | no `'continue'`, no answer, `close()` waits |
| `req.socket.destroySoon()` in the handler | `ECONNRESET` | `TypeError: … is not a function` |
| `net.createServer(s => s.setTimeout(100, …))` | the timeout | `TypeError: … is not a function` |

`writeContinue` throws by name (compat `http.md`): a fetch Response has one status. Node's server sends
the 100 itself unless `'checkContinue'` is heard.

## Next

RED: the first program against live Node. Between a client and a server of one registry the 100 needs no
Response: can the exchange carry it?
