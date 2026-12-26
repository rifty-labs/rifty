---
area: net
status: draft
title: A server whose client left in the middle of an upload nobody reads does not end after `close()`
created: 2026-12-25
why: the process stays for good where Node's exits at once
sources: ["PR #1029 review, 2026-12-25"]
code: [packages/net/src/http/server-socket.ts, packages/net/src/http/request.ts]
---

## Context

Chromium, COI, two processes: the client writes 600 KB of an unfinished `POST` and exits. The server neither reads the
body nor answers, and has called `server.close()`. Node 24.16.0 exits at once; rifty was still there after 6 s. With
30 KB, or once the head of the answer went out, it exits at once. `main` 6403a2ae47 hangs in all four with
`http.request`.

`ServerSocket.carry` leaves a parked upload to hear of the reset at its next read or reply, and there is none.

## Next

RED first: the four cells, `http` and `fetch`. Node's socket reads on while the request's 64 KB are not full and stops
after: why it still learns of the end has to be measured, not assumed.
