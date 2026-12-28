---
area: net
status: draft
title: A project's server answers at every loopback address, whichever it listens at
created: 2026-12-28
why: a server at 127.0.0.1 answers a client of ::1 and the reverse, where Node's client gets ECONNREFUSED, so a program that works here can fail on a real machine; two servers cannot share a port at two addresses
sources: [ADR-0315, ADR-0671, ADR-0707]
code: [packages/io/src/port-table.ts, packages/net/src/registry.ts, packages/net/src/http/exchange.ts]
---

## Context

Beside Node 24.16.0, `http` and `net` alike:

| Server | Client | Node | rifty |
|---|---|---|---|
| `listen(0, '127.0.0.1')` | `::1`, or `localhost` with `family: 6` | `ECONNREFUSED` | connects |
| `listen(0, '::1')` | `127.0.0.1`, or `localhost` with `family: 4` | `ECONNREFUSED` | connects |

A port has one owner whatever its host: the registry and the port table (ADR-0671) key by port and keep
no address, and a cell of the table has no bit left for one (`TAKES`, `BYTES`). `address()` says
`127.0.0.1` for any host (ADR-0315). Declared for the agent in `cases/http/agent-matrix.declared.ts`
(`agent-option/family=6`).

## Question

Is the bind address worth a wider cell, with `address()`, `EADDRINUSE` at one address of two, the
preview (it asks for a port, not an address) and the no-COI Web Locks to follow?
