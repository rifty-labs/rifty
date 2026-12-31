---
area: net
status: draft
title: "A socket `http.request` upgraded to a host outside, never answering the server's Close sent right behind the 101, gets no `'end'` or `'close'` when the server ends the connection"
created: 2026-12-31
why: "a program that reads the WebSocket frames itself and waits for `'end'`/`'close'` of a connection the server has ended: Node gives both, rifty neither"
sources: ["reference/outside-upgrade-close-no-end, 2026-12-31, main 18887f8d88: Node v24.16.0 against rifty on the parity runner's Node host and in Chromium 148.0.7778.96 (COI Workbench)", "seen in the work on PR #2228"]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/http/client-upgrade-file.ts]
---

## Context

`reference/outside-upgrade-close-no-end/`: `server.cjs` answers an upgrade with 101, at once a Close (1000
`bye`), then `socket.end()` (`/destroy`: `socket.destroy()`). `client.cjs`: `http.request` with
`Upgrade: websocket` to it at an address rifty takes for outside (Node host: a non-loopback IPv4; Chromium:
`outside.localhost`); in `'upgrade'` it logs the socket's `data`/`end`/`error`/`close`, never answers the Close.

`/end` and `/destroy` alike:

| run | output | ends |
|---|---|---|
| Node v24.16.0 (35 runs per path) | `upgraded 101`, `data 880503e8627965`, `end`, `close` | exit 0 |
| rifty, Node host (`node-host.probe.ts`, 15 runs per path) | `upgraded 101`, `data 880503e8627965` | by itself, 0.3–1.4 s (drain cap 5 s) |
| rifty, Chromium, COI (`chromium.probe.ts`, terminal of the Workbench, 20 runs per path) | `upgraded 101`, `data 880503e8627965` | exit 0 |

In Node the Close came in `head` of `'upgrade'`, not as `data`, in 3 of 35 runs (`/end`) and 7 of 35
(`/destroy`); `end` and `close` in every one.

npm `ws` 8.23.0 (`ws-client.cjs`; it answers the Close itself): Node `open`, `close 1000 bye` (Node host, 35 of 35
per path); rifty the same in Chromium (20 of 20 per path), on the Node host 34 of 35 (`/end`) and 32 of 35
(`/destroy`), the rest `open` alone (not analysed).

By reading: `client-upgrade-file.ts` `onClose` hands the browser `WebSocket`'s `close` to
`UpgradeSocket.receiveClose` with the server's code; for a code other than 1006 that pushes the Close as data, and
EOF waits for the program's own Close or `end()` (`upgrade-socket.ts:169-181`), which this client never gives.

Neighbours: `net/ws-bridge-close` (same lines, a server of the project, whose peer can still reply); open PR
#2228, `net/outside-upgrade-socket-hold` (the same native path: what holds the process, a server gone without a
Close; its Next also names peer EOF for the 1006 `close`).

## Next

Owner net. RED first: the table as a parity case and a browser-unit row. Unverified direction: the native path's
`close` as the peer's EOF. Open: the browser answers the Close itself, so a server that waits for the reply before
it ends the connection has one the program never sent; that case is not measured, in Node or here.
