---
area: net
status: draft
title: "A socket `http.request` upgraded to a host outside, neither answering the server's Close nor ending, gets no `'end'` or `'close'` when the server ends the connection"
created: 2026-12-31
why: "a program that reads the WebSocket frames itself, neither answers the server's Close nor calls `end()`, and waits for `'end'`/`'close'` when the server ends the connection: Node gives both, rifty neither"
sources: ["reference/outside-upgrade-close-no-end, 2026-12-31: Node v24.16.0 against rifty in Chromium 148.0.7778.96 (COI Workbench, main 18887f8d88) and on the parity runner's Node host (that main with PR #2228, a74de0b764, merged in)", "seen in the work on PR #2228"]
code: [packages/net/src/http/upgrade-socket.ts, packages/net/src/http/client-upgrade-file.ts]
---

## Context

`reference/outside-upgrade-close-no-end/`: `server.cjs` answers an upgrade with 101, at once a Close (1000
`bye`), then `socket.end()` (`/destroy`: `socket.destroy()`; `/late`: a text frame at once, the Close and
`end()` 300 ms later). `client.cjs`: `http.request` with `Upgrade: websocket` to it at an address rifty takes for
outside (Node host: a non-loopback IPv4; Chromium: `outside.localhost`); in `'upgrade'` it logs the socket's
`data`/`end`/`error`/`close`, never answers the Close, never calls `end()`.

`/end`, `/destroy` and `/late` (its text frame, `81026869`, comes first) alike, every run:

| run | after `upgraded 101` | process ends |
|---|---|---|
| Node v24.16.0 (100 runs per path) | the Close, `end`, `close` | exit 0 |
| rifty, Chromium, COI (`chromium.probe.ts`, terminal of the Workbench, 20 runs per path) | the Close | exit 0 |
| rifty, Node host with #2228 (`node-host.probe.ts`, 50 runs per path) | the Close | by itself, within 1.1 s (drain cap 5 s) |

The Close is `data 880503e8627965`; in Node what comes right behind the 101 can be in `head` of `'upgrade'`
instead (the Close in 4 of 100 runs of `/end`, 11 of 100 of `/destroy`).

Without #2228 the Node host does not wait for an open outside WebSocket (#2220): that the process ends proves
nothing there, and `/late` stops before the Close.

npm `ws` 8.23.0 (`ws-client.cjs`; it answers the Close itself; `/end`, `/destroy`) is as in Node: `open`,
`close 1000 bye`; per path 20 of 20 in Chromium, 150 of 150 on the Node host with #2228.

By reading: `client-upgrade-file.ts` `onClose` hands the browser `WebSocket`'s `close` to
`UpgradeSocket.receiveClose` with `event.code`; for a code other than 1006 that pushes the Close as data, and
EOF waits for the program's own Close or `end()` (`upgrade-socket.ts:132-141`, `169-204`), which this client never
gives.

Neighbours: `net/ws-bridge-close` (same lines, a server of the project, whose peer can still reply);
`net/outside-upgrade-socket-hold` (PR #2228; the same native path: what holds the process, a server gone without a
Close).

## Next

Owner net. RED first: the table as a parity case (`head` and `data` joined) and a browser-unit row. Unverified
direction: the native path's `close` as the peer's EOF. Open: the browser answers the Close itself, so a server that
waits for the reply before it ends the connection has one the program never sent; no program here covers that. Not
measured: no-COI.
