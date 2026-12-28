---
area: net
status: draft
title: "HTTP over a path: `http.Server.listen('/path')` and `socketPath`"
created: 2026-12-27
why: a daemon that serves HTTP on a Unix socket and its client (`http.request({ socketPath })`) throw by name, though raw bytes pass there
sources: [docs/adr/net/0707-programs-of-a-project-meet-at-a-port-with-bytes-of-any-protocol.md, docs/adr/net/0660-a-path-socket-is-a-link-in-the-project-file-system-and-a-channel-per-connection.md]
code: [packages/net/src/net.ts, packages/net/src/http/server.ts]
---

## Context

`net.Server` and `net.Socket` meet at a path with raw bytes (ADR-0660, ADR-0707). `http.Server` takes no such connection: it answers
exchanges (ADR-0644), and `[acceptBytes]` is unset on it. Its bytes need an HTTP/1.1 parser on the server's side; the client half
exists since ADR-0705.

## Question

Does `http.Server` take its connections as bytes everywhere (a port of another process too), or at a path only?
