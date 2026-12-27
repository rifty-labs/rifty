---
area: net
status: draft
title: "`process.exit()` in the turn of the last write loses it, and a reply given in a callback comes 2 s late"
created: 2026-12-23
why: "`res.end(body); process.exit()` and `req.end(body, () => process.exit())` hand the bytes to the kernel in Node; here they never leave the program"
user_story: As a developer whose program answers or reports and exits, I want the other process to get it as in Node, but today it gets `ECONNRESET`, or waits 2 s
sources: ["PR #1027 review, 2026-12-23: Chromium, COI Workbench", "PR #1046 review, 2026-12-23", "PR #1029 review, 2026-12-25"]
code: [packages/net/src/cross-realm/loopback.ts, packages/net/src/http/reply.ts, packages/net/src/http/client-request.ts]
---

## Context

Between two processes, COI Workbench in Chromium, 2026-12-25; Node 24.16.0 gives the whole body in each row:

| the program that exits | the other side |
|---|---|
| `res.end(x); process.exit()` | `ECONNRESET` |
| `req.end(x, () => process.exit())`, `http.request` | the server never sees the request |
| `res.end(x, () => process.exit())`, exit on `'finish'`, `'close'` or in `server.close()`'s callback | the whole answer, 2 s later; one with more than 2.5 MiB still unread is cut |

`exit()` parks the thread. The body goes from `Reply` to the channel in promise jobs behind a `ReadableStream`. A
parked thread runs none. Chromium ends it by force 2 s later and lets the jobs still queued run: that is how the third
row arrives (`fetch-loopback.spec.ts`, "what a program sent"), not by design of ours.
`docs/backlog/net/reference/graceful-exit.mjs` is that row with `server.close()`.

The preview, a client like any other since ADR-0688 (2026-12-26): the first row is a 502, the third the whole page after
about 2 s. After a `server.close()` without `exit()` the page comes at once.

A larger answer (PR #1722 review, 2026-12-27; 4 and 20 MB, `res.end(x, () => process.exit())`): the client has the
head, then the body breaks (before ADR-0688 a 502 in the preview). `Reply.whenReady` calls a body that was given whole
done at once, so `'finish'` comes before the rest has gone out; Node's comes once the kernel has taken all of it.

Node's kernel has the bytes when `write()` returns.

A raw server is the same: `socket.end(reply, () => process.exit())`, or on `'finish'` or `'close'` (PR #1027).

## Next

RED first: the first two rows in the browser. The bytes must be posted in the write itself, as far as the window
allows (2.5 MiB), or at the latest by `endSockets`, before the thread is parked; the server can then tell its end at
once too, as the client does.
