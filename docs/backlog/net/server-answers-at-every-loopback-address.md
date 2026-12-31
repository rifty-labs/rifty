---
area: net
status: draft
title: A project's server answers at every loopback address, whichever it listens at
created: 2026-12-28
why: a server at 127.0.0.1 answers a client of ::1 and the reverse, where Node's client gets ECONNREFUSED, so a program that works here can fail on a real machine; two servers cannot share a port at two addresses
sources: [ADR-0315, ADR-0671, ADR-0707, "C25 probe against Node 24.16.0, parity-runner, 2026-12-31", tools/node-parity-runner/cases/http/loopback-peer-address.case.ts]
code: [packages/io/src/port-table.ts, packages/net/src/registry.ts, packages/net/src/http/exchange.ts]
---

## Context

Beside Node 24.16.0, `http` and `net` alike:

| Server | Client | Node | rifty |
|---|---|---|---|
| `listen(0, '127.0.0.1')` | `::1`, `::`, or `localhost` with `family: 6` | `ECONNREFUSED` | connects |
| `listen(0, '::1')` | `127.0.0.1`, or `localhost` with `family: 4` | `ECONNREFUSED` | connects |

The same missing address decides who a server sees (C25, 2026-12-31): an IPv4 client of `listen(0)` is
`::ffff:127.0.0.1` `IPv6` at Node's server, both `remoteAddress` and `localAddress`, and `127.0.0.1` `IPv4` at
rifty's `req.socket`; of `listen(0, '127.0.0.1')` `127.0.0.1` at both. `net.Server`: `net/path-socket-differences`.

A port has one owner whatever its host: the registry and the port table (ADR-0671) key by port and keep
no address, and a cell of the table has no bit left for one (`TAKES`, `BYTES`). `address()` says
`127.0.0.1` for any host (ADR-0315). Declared for the agent in `cases/http/agent-matrix.declared.ts`
(`agent-option/family=6`).

`localhost` is `127.0.0.1` alone. On a machine whose hosts file has `::1` for it too, Node's socket tells of both, a `'lookup'` and a
`'connectionAttempt'` each, and goes on to the second where the first refuses; rifty tells of one (seen in CI, 2026-12-28).

`net.connect` to `127.1`, `0` or `0x7f000001` goes outside; Node's resolver reads each as an IPv4 address of
the loopback. `fetch` and `http.request` reach the project: a URL writes them out (seen in review, 2026-12-29).

## Question

Is the bind address worth a wider cell, with `address()`, `EADDRINUSE` at one address of two, the
preview (it asks for a port, not an address) and the no-COI Web Locks to follow?
