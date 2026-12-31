---
area: net
status: draft
title: The sockets of a local HTTP exchange tell fewer of their ends than Node's
created: 2026-12-31
why: a program that logs or checks `res.socket.localPort`, `req.socket.remotePort`, `socket.address()` or the address of an upgrade reads `undefined`, `0`, a TypeError or `127.0.0.1` where Node gives the connection's ends
sources: ["C25 probes against Node 24.16.0, parity-runner, 2026-12-31", tools/node-parity-runner/cases/http/loopback-peer-address.case.ts]
code: [packages/net/src/http/client-socket.ts, packages/net/src/http/server-socket.ts, packages/net/src/http/upgrade-socket.ts, packages/net/src/http/client.ts, packages/net/src/http/socket.ts]
---

## Context

Node 24.16.0 and rifty, `http.get` to a server of the same program that listens with `listen(0)` (C25 probe,
after the C25 fix; `N` = a port number above 0):

| End | Node | rifty |
|---|---|---|
| client `res.socket` `localAddress`, `localPort`, `remotePort` | `127.0.0.1` or `::1`, `N`, `N` | `undefined` |
| client `res.socket.address()` | `{ address, family, port }` | TypeError |
| server `req.socket.remotePort` | `N` | `0` |
| server `req.socket.address()` | `{ address, family, port }` | TypeError |
| server `'upgrade'` `req.socket`, IPv4 client | `::ffff:127.0.0.1` `IPv6`, local `::ffff:127.0.0.1` | `127.0.0.1` `undefined`, local `127.0.0.1` |
| server `'upgrade'` `req.socket`, `::1` or `family: 6` | `::1` `IPv6`, local `::1` | `127.0.0.1` `undefined`, local `127.0.0.1` |
| client `'upgrade'` socket, IPv4 | `127.0.0.1` `IPv4` | `127.0.0.1` `undefined` |
| client `'upgrade'` socket, `::1` or `family: 6` | `::1` `IPv6`, local `::1` | `127.0.0.1` `undefined`, local `127.0.0.1` |

The plain exchange's addresses are as in Node since C25 (`http/loopback-peer-address`); the client's socket tells them
once the answer came (Node's from `'connect'` on, so on `'continue'` and a reset too). The client's port is
nowhere: the exchange takes none (`net.connect` takes one, `takeClientPort`). The upgrade goes over its own
socket, whose addresses are fixed (`upgrade-socket.ts`; `client.ts` gives `openUpgrade` `127.0.0.1` for a local route). IPv4 at a server that
listens without a host: `net/server-answers-at-every-loopback-address`. Compat: row `req.socket` of `http.md`.

## Question

Which of these ends can the exchange give without a TCP connection: a client port taken as `net.connect` takes
it (and told to the server as `remotePort`), `address()` from the same ends, the upgrade's addresses from the
URL as the plain exchange's?
