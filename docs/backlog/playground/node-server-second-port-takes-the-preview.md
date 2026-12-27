---
area: playground
status: draft
title: A `node-server` project that opens a port below its own loses its preview, and `run().ready` never comes
created: 2026-12-27
why: A web server at 5173 with an API at 3001 shows the API, and whoever awaits `ready` waits for ever
sources: [https://github.com/rifty-labs/rifty/pull/1838]
code: [packages/workbench/src/workers/workbench-project-runtime.ts]
---

## Context

`onPortsChanged` gives the dev-server slot to `ports[0]` of the sorted set, not to the project's own
port. In Chromium, on #1838 (6eda26f67b): `PORT` 5173, the program opens 3001 too; the list shows 3001
alone, the frame shows the API, `ready` had not come after 4.5 s. main has the same line; not run there.
With files saved during the boot it comes out right by accident: `dev-ports` is dropped
(`dev-ports-dropped-while-boot-flushes.md`), so fix this one first or both together.

## Question

The project's port if it is in the set, else the first; and should the other ports be in the list as a
`node` program's are?
