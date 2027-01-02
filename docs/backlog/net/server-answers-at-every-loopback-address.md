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

Since C07 (2027-01-01) a bare host in another spelling is the project as its canonical address is, so it shares
this difference. With a server at `listen(0, '::1')`, Node 24.16.0 gives `ECONNREFUSED` and rifty connects, in 18 cells
of the C07 matrix in the parity runner: `net.connect(port, host)` and `net.connect({ host })` to `127.1`, `127.0.1`,
`0x7f.1`, `0x7f.0.0.1`, `0177.0.0.1`, `2130706433`, `0x7f000001`, `0` and a full-width `localhost`. On main these
matched Node only by chance: the socket went outside and was refused there (in Chromium, `Failed to fetch`). There
is also `https.get({ host })` to those numbers and to `LOCALHOST` / `LocalHost`, which was a `NotImplementedError`
before, and nodemailer to the numbers (14 cells, no-COI).

Linux takes `127.255.255.255` for a broadcast address: Node gives `ENETUNREACH` whatever the server listens at, rifty
connects, by the address itself and since C07 by its other spellings (`127.16777215`, `0x7fffffff`).
`http.request({ host: '127.1', family: 6 })` connects: Node gives `EAI_ADDRFAMILY`, as `net.connect` does here.
Under a program's own `net.Socket.prototype.connect`, `'lookup'` and `'connectionAttempt'` say `127.0.0.1` for `127.2`
and `0` too (Node: `127.0.0.2`, `0.0.0.0`), and come before the error of a lookup that fails.

A program's own `lookup` that puts IPv6 first (C26, from the audit of 2026-12-29, graded reproduced; rerun on main
`378cd93797`): `net.connect({ host: 'localhost', port, lookup })` answering `[::1, 127.0.0.1]`, a server at `listen(0)`
→ Node's server sees `::1` `IPv6`, rifty's `127.0.0.1` `IPv4`; a server that lets in by the client's address (smtp-server
in `onConnect`, a reviewer's run) refuses it. `[::1]` alone agrees. Repro: `r-net-1/cases/c26/lookup.case.ts` of the
audit (`socket-peer.ts` takes the first IPv4 of the list).

## Question

Is the bind address worth a wider cell, with `address()`, `EADDRINUSE` at one address of two, the
preview (it asks for a port, not an address) and the no-COI Web Locks to follow?
