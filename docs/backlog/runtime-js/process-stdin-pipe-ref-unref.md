---
area: runtime-js
status: draft
title: A piped `process.stdin` has no `ref()` and `unref()`
created: 2026-12-24
why: Node's piped stdin is a `net.Socket`; a program that calls `process.stdin.unref()` so that stdin does not hold it dies in rifty with a TypeError
sources: [docs/public/compat/process.md]
code: [packages/runtime-js/src/builtins/process-stdin-reader.ts, packages/runtime-js/src/builtins/tty-classes.ts]
---

## Context

Found by the review of PR #1444. Run 2026-12-24: a program spawns `node stdin2.cjs`, whose stdin is then a pipe, and
the child prints `s.constructor.name, typeof s.ref, typeof s.unref` for `s = process.stdin`.

| host | result |
|---|---|
| Node v24.16.0, 3 of 3 | `Socket function function` |
| Workbench COI, main `cd5678e83`, 3 of 3; after #1240, 5 of 5 | `Duplex undefined undefined` |

On a terminal both exist and move the stream's hold (`tty-classes.ts`, parity `process/tty-stdin-ref`), and the reader
under both keeps that hold already (`process-stdin-reader.ts`). In Node a stdin from a file or `/dev/null` is an
`fs.ReadStream` without them (3 of 3 with `/dev/null`), so a stdin from a file must not gain them. Not measured: no-COI, the isolate host.

Dedup: `process-stdin-pull-surface`, `process-stdin-no-input-never-ends`, `isolate-stdio-socket-members` (stdout and
stderr) do not name them. Owner: runtime-js stdin. Trigger: a program that calls one on a piped stdin.
