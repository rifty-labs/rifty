---
area: runtime-js
status: draft
title: "`spawn(file, args, { argv0 })` is ignored: the child sees `file` as its name"
created: 2026-12-20
why: "Node passes `argv0` as the program's argv[0]; rifty's `spawn` drops it silently, so `sh`'s `$0` in its diagnostics (and a node child's `process.argv0`) differ, while the synchronous forms refuse it by name"
sources: [packages/runtime-js/src/builtins/child_process-spawn-sync.ts, packages/shell/src/child-commands.ts]
code: [packages/runtime-js/src/builtins/child_process.ts, packages/runtime-js/src/builtins/child_process-commands.ts]
---

## Context

Observed (PR t3/sh-line-exit review, Node 24.16.0, dash 0.5.12):
`spawn('sh', ['-c', 'exit bad'], { argv0: 'my-script' })` → Node stderr
`my-script: 1: exit: Illegal number: bad`, 2; rifty `sh: 1: exit: Illegal number: bad`, 2.
`child_process.ts` never reads `options.argv0`, so the option is dropped for every program; the
lookup already carries an `argv0` (`ChildCommandExecutor.lookup` `at.argv0`, the `sh -c` route
names `$0` from it). The synchronous forms
refuse the option by name (`child_process.<form>.argv0`); `exec` and `execFile` check and drop it, as Node. Owner: runtime-js. Trigger: a program spawning with `argv0`. Dedup: no
`argv0` item in `docs/backlog`.

The same with no option: a node child started by a path has that path as `process.argv0` and `process.title` in
Node; rifty's are always `node` (2026-12-28).
