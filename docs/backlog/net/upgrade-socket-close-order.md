---
area: net
status: draft
title: "An upgraded socket closes too early, and `destroySoon()` drops its `'finish'`"
created: 2026-12-28
why: a program told of the close by the socket hears it before the immediates it queued earlier, and code that waits for `'finish'` after `destroySoon()` waits for ever
sources: ["PR #1839, work on issue #1735, 2026-12-28"]
code: [packages/net/src/http/upgrade-socket.ts]
---

## Context

A `101` between two sockets of one program (`http.request` and `server.on('upgrade')`). The call, then
at once `setTimeout(…, 10)`, `setImmediate`, 20 ms busy. S the server's socket, C the client's. Node
v24.16.0 and rifty in the parity runner (`49621fb87b`), 6 runs each, no row varied.

| call | Node | rifty |
|---|---|---|
| `C.destroySoon()` | C finish, S end, immediate, C close, timer | C close, S end, immediate, timer |
| `C.destroy()` | S end, immediate, C close, timer | C close, S end, immediate, timer |
| `S.destroySoon()` | S finish, C end, C finish, immediate, C close, S close, timer | S close, C end, immediate, C finish, C close, timer |
| `S.destroy()` | C end, C finish, immediate, C close, S close, timer | S close, C end, immediate, C finish, C close, timer |

`_destroy` tells `'close'` from a tick, not behind the immediates of the turn.

Who meets it, read from the sources: `ws` 8.23.4 calls `socket.destroy()` in `terminate()` and when its
close timer ends, and tells its own `'close'` from the socket's. `http-proxy` 1.18.1 pipes the two
sockets and uses `end()` and `destroy()`. Neither calls `destroySoon()`, neither was run for this.

## Next

RED first: the table as a parity case. Then `'close'` through `handleCompletion`, not ahead of what the peer hears in Node, and
`destroySoon()` that ends the socket before it destroys it. `net/ws-bridge-close` changes the same lines.
