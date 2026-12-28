---
area: playground
status: draft
title: A `node-server` project's other ports are not in the preview list
created: 2026-12-27
why: An API that the project's program opens beside its page has no entry, so the user cannot pick it; started by any other command, the same program has both
code: [packages/workbench/src/workers/workbench-project-runtime.ts, packages/workbench/src/workers/preview-registry.ts]
---

## Context

The registry has one slot for the dev server, and `onPortsChanged` gives it the project's port. That is so
only when the `dev` script is exactly `node <entry>`. In Chromium, a program on 5173 and 3001: the list is
5173 alone (`preview-project-port.spec.ts`); with `node ./server.js`, or as an `npm-dev-server` project (5173
written in the program, there is no `PORT`), it is both.

## Question

Should every port of the program be listed, as a `node` program's are, with `ready` and the status
still on the project's own?
