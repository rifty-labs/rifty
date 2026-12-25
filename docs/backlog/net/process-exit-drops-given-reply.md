---
area: net
status: draft
title: "`process.exit()` right after `server.close()` loses a reply already given to another process"
created: 2026-12-23
why: the usual graceful shutdown, `process.on('SIGTERM', () => server.close(() => process.exit(0)))`, drops the request it was meant to finish
user_story: As a developer stopping a server that still answers, I want its last reply to arrive as in Node, but today the client of another process never hears it
sources: ["PR #1027 review, 2026-12-23: Chromium, COI Workbench", "PR #1046 review, 2026-12-23"]
code: [packages/net/src/cross-realm/preview-port.ts, packages/net/src/cross-realm/answer-until-drained.ts]
---

## Context

Since PR #1027 `close()` waits for the reply being prepared. The reply is still lost: the callback runs
once the program gave it, `process.exit()` in it ends the realm, and the client, asked over a
BroadcastChannel, gets no answer and no error.

`docs/backlog/net/reference/graceful-exit.mjs` (a message stands for the signal), 2026-12-23:

| host | the child | the parent |
|---|---|---|
| Node 24.16.0 | `closing`, `closed` after the reply | `answer 200 hello`, `exit 0` |
| COI Workbench, exit in the callback, 5 of 5 | the same | no answer in 6 s |
| COI Workbench, exit 200 ms after it, 2 of 2 | the same | `answer 200 hello`, `exit 0` |

Not traced which step the exit cuts (the bridge's posting of the frames is the guess). In Node the
bytes are in the kernel by then and outlive the process.

A raw server is the same: `socket.end(reply, () => process.exit())`, or on `'finish'` or `'close'`. Node's
client in another process gets the reply, rifty's nothing, as on main before PR #1027.

## Next

RED first: the program as a browser row. A given reply must be posted before the realm ends. A large
one whose reader is slow is the same question: in Node the kernel holds about 2.6 MB of it.
