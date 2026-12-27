---
area: net
status: draft
title: "no-COI: two processes that listen(0) get the same port"
created: 2026-12-24
why: "each process picks the first free port of its own registry, so two children with a server on port 0 both get 49152 and both handle a request to it, where Node gives each its own"
sources: [docs/adr/net/0731-without-a-table-of-ports-a-listening-process-holds-its-port-s-web-lock.md]
code: [packages/net/src/registry.ts, packages/net/src/http/server.ts, packages/net/src/net.ts]
---

## Context

ADR-0731 §5 leaves port 0 unclaimed. Review of PR #1475 (2026-12-24, no-COI SDK, Chromium): a program spawns
two children, each `http.createServer(…).listen(0)`, and sends one request to the first one's port. Node
24.16.0: two ports, the first handler runs. rifty: one port, both handlers run, the client gets one reply.
One such server works, and so do two in one process.

COI is as Node since ADR-0671: a table of ports in shared memory, which no-COI has not.

## Question

Who gives a port out once for all processes of a no-COI project: a claim for port 0 too (ADR-0731), or the
owner's realm. Declared until then (`docs/public/compat/http.md`, `listen(0)`).
