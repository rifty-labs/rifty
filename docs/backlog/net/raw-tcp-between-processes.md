---
area: net
status: draft
title: Raw TCP on a port, and HTTP over a path, between a project's own programs
created: 2026-12-24
why: a database or mail server written in JavaScript (pg, redis, SMTP protocols) and its client cannot meet on a port, only on a path
sources: [docs/adr/net/0660-a-path-socket-is-a-link-in-the-project-file-system-and-a-channel-per-connection.md, docs/adr/net/0017-net-scope-and-streaming-rewrite.md]
code: [packages/net/src/net.ts, packages/net/src/path-socket.ts]
---

## Context

`net.connect(port)` speaks HTTP/1.1 only and refuses other bytes by name (ADR-0689); `net.Server` on a port gets one framed request per
connection. So `pg` against `pg-gateway`/PGlite's socket server, `redis`/`ioredis` against `redis-memory-server`
written in JS, `nodemailer` against `smtp-server` fail in the project, though both ends are ours. A path socket
(ADR-0660) already carries raw bytes between processes. Hosts outside the browser stay out of reach.

The reverse gap: `http.Server.listen('/path')` and `http.request({ socketPath })` throw by name, their bytes would
need an HTTP/1.1 parser on the server's side.

## Next

One server per port: raw peers and HTTP exchanges must meet the same `net.Server`. `PathSocket` over the port's
name instead of a file entry; `net.connect(port)` stops being an HTTP exchange when the peer is no `http.Server`.
Oracle: `pg` + `pg-gateway`, `ioredis`, `nodemailer` + `smtp-server` on Node 24.16.0.
