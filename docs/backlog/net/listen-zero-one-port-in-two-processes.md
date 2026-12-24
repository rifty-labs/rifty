---
area: net
status: draft
title: "Two processes that listen(0) get the same port"
created: 2026-12-24
why: "each process picks the first free port of its own registry, so two children with a server on port 0 both get 49152 and both handle a request to it, where Node gives each its own"
sources: [docs/adr/net/0186-cross-realm-eaddrinuse-via-per-port-bind-claim-broadcast.md]
code: [packages/net/src/registry.ts, packages/net/src/http/server.ts, packages/net/src/net.ts]
---

## Context

ADR-0186 D5 left port 0 unclaimed. Review of PR #1475 (2026-12-24, no-COI SDK, Chromium): a program spawns
two children, each `http.createServer(…).listen(0)`, and sends one request to the first one's port. Node
24.16.0: two ports, the first handler runs. rifty: one port, both handlers run, the client gets one reply.
`allocateEphemeralPort` is the same code in a COI child. One such server works, and so do two in one process.

## Question

The planned table of the project's ports (after PR #1027) gives a port out once for all processes and
closes this. Until then it stays declared (`docs/public/compat/http.md`, `listen(0)`).
