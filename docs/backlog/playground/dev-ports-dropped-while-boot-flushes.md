---
area: playground
status: draft
title: A `node-server` project's port closed while its boot saves files stays in the list
created: 2026-12-27
why: The preview opens on a port nobody serves, until the program listens again
sources: [https://github.com/rifty-labs/rifty/pull/1838]
code: [packages/workbench/src/workers/owner-child-dev-server.ts]
---

## Context

The owner drops `rifty:dev-ports` until its boot resolves (`listening` in
`owner-child-dev-server.ts`), and after `rifty:dev-ready` the boot still waits for `flush()`. A
server that closes in between, in a later turn than it opened, stays announced: the list shows its
port, the frame `nothing listens on port <port>`. Found by reading, in review of #1838; a port closed
in the turn it opened no longer gives `rifty:dev-ready`. The sets that come before `rifty:dev-ready`
are rightly ignored (`owner-child-dev-server.test.ts`).

## Question

Is such a boot still `starting` until a port stays open, or `running` and then `stopped`?
